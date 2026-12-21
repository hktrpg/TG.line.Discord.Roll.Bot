"use strict";
if (!process.env.mongoURL) return;

const fs = require('node:fs');
const crypto = require('node:crypto');
const schema = require('../db/schema.js');
const i18n = require('../i18n/i18n.js');
const checkMongodb = require('../db/watchdog.js');
const timerManager = require('../runtime/timer-manager');

const userCache = new Map();
const welcomeChecks = new Set();
const USER_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const USER_CACHE_MAX = 50_000;
let userCacheClearInterval;

function startUserCacheClearInterval() {
    if (userCacheClearInterval) timerManager.clearInterval(userCacheClearInterval);
    userCacheClearInterval = timerManager.setInterval(() => userCache.clear(), USER_CACHE_TTL_MS);
}

function pruneUserCacheIfNeeded() {
    if (userCache.size <= USER_CACHE_MAX) return;
    const toDelete = userCache.size - USER_CACHE_MAX;
    const keys = [...userCache.keys()].slice(0, toDelete);
    for (const k of keys) userCache.delete(k);
}

startUserCacheClearInterval();

const readJsonFile = (filename) => {
    try {
        const data = fs.readFileSync(filename);
        if (!data) throw new Error('File is empty');
        const parsed = JSON.parse(data);
        if (!parsed.joinMessage || !parsed.firstTimeUseMessage) {
            throw new Error('Invalid message format');
        }
        return parsed;
    } catch (error) {
        console.error(`Error reading ${filename}:`, error);
        return { joinMessage: [], firstTimeUseMessage: [] };
    }
};

function updateMessageCache() {
    try {
        const newCache = readJsonFile("./assets/message.json");
        if (Object.keys(newCache).length > 0) {
            messageCache = newCache;
        }
    } catch (error) {
        console.error('[MessageCache] Update failed:', error);
    }
}

let updateTimer;
const startUpdateTimer = () => {
    if (updateTimer) timerManager.clearInterval(updateTimer);
    updateTimer = timerManager.setInterval(updateMessageCache, 60 * 60 * 1000);
};

let messageCache = readJsonFile("./assets/message.json");
startUpdateTimer();

function joinMessages(messages) {
    return messages.join("\n");
}

/**
 * @param {string|{locale?: string, groupid?: string, userid?: string, channelType?: *, botname?: string}} options
 */
async function resolveWelcomeLocale(options = {}) {
    if (typeof options === 'string') {
        return i18n.normalizeLocale(options);
    }
    if (options.locale) {
        return i18n.normalizeLocale(options.locale);
    }
    await i18n.init();
    return i18n.resolveLocale({
        groupid: options.groupid,
        userid: options.userid,
        channelType: options.channelType,
        botname: options.botname
    });
}

async function getWelcomeLines(type, locale) {
    try {
        await i18n.init();
        const t = i18n.createTranslator(locale);
        const bodyKey = type === 'join' ? 'welcome.join_message' : 'welcome.first_time_message';
        const body = t(bodyKey, { returnObjects: true });
        const guide = t('welcome.i18n_guide', { returnObjects: true });
        if (Array.isArray(body) && body.length > 0) {
            return [...body, ...(Array.isArray(guide) ? guide : [])];
        }
    } catch (error) {
        console.error('[Message] Failed to load welcome from lang:', error.message);
    }

    const fallback = type === 'join' ? messageCache.joinMessage : messageCache.firstTimeUseMessage;
    return Array.isArray(fallback) ? [...fallback] : [];
}

async function buildWelcomeMessage(type, options = {}) {
    const locale = await resolveWelcomeLocale(options);
    if (options.botname === 'Discord' || options.botname === 'Telegram') {
        const { quickStart } = require('./welcome');
        const data = await quickStart({ ...options, locale, join: type === 'join' });
        return data.plain;
    }
    return joinMessages(await getWelcomeLines(type, locale));
}

async function joinMessage(options = {}) {
    return buildWelcomeMessage('join', options);
}

async function firstTimeMessage(options = {}) {
    return buildWelcomeMessage('first_time', options);
}

async function newUserChecker(userid, botname) {
    if (!checkMongodb.isDbOnline()) return false;

    const hash = crypto.createHash('sha256')
        .update(userid.toString())
        .digest('base64');

    const cacheKey = `${hash}:${botname}`;
    // Text and slash handlers can overlap while the first lookup is in flight.
    if (userCache.has(cacheKey) || welcomeChecks.has(cacheKey)) return false;
    welcomeChecks.add(cacheKey);

    try {
        const user = await schema.firstTimeMessage.findOne({
            userID: hash,
            botname
        }).lean();

        if (!user) {
            userCache.set(cacheKey, true);
            pruneUserCacheIfNeeded();
            await new schema.firstTimeMessage({
                userID: hash,
                botname
            }).save();
            return true;
        }

        userCache.set(cacheKey, true);
        pruneUserCacheIfNeeded();
        return false;
    } catch (error) {
        console.error('newUserChecker Error:', error);
        return false;
    } finally {
        welcomeChecks.delete(cacheKey);
    }
}

async function maybeSendFirstTimeWelcome(userid, botname = 'Discord', options = {}) {
    if (!userid || !process.env.mongoURL) return false;
    const isNew = await newUserChecker(userid, botname);
    if (!isNew) return false;
    return firstTimeMessage({ userid, botname, ...options });
}

module.exports = {
    joinMessage,
    newUserChecker,
    firstTimeMessage,
    buildWelcomeMessage,
    maybeSendFirstTimeWelcome
};
