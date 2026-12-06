'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkRateLimit, rejectIfApiRateLimited } = require('../limits');
const { resolveWwwLocale, getWwwT, i18n } = require('../locale');
const { MESSAGE_SPLITOR, jsonEscape } = require('../dice-input');
const analytics = require('../../modules/analytics');
const parseRouter = require('../../modules/roll-worker/parse-router');

// 自動完成模組註冊系統
const autocompleteModules = {};

// 快取配置
const CACHE_CONFIG = {
    TTL: 5 * 60 * 1000, // 5分鐘
    MAX_SIZE: 1000, // 最大快取項目數
    SEARCH_TTL: 2 * 60 * 1000, // 搜尋結果快取2分鐘
    MAX_SEARCH_CACHE: 500 // 最大搜尋快取數
};

// 速率限制配置 (保留用於未來擴展)
// const RATE_LIMIT_CONFIG = {
//     autocomplete: {
//         windowMs: 60_000, // 1分鐘
//         max: 100, // 每分鐘最多100次請求
//         skipSuccessfulRequests: false
//     }
// };

// 效能監控
class AutocompleteMonitor {
    constructor() {
        this.stats = new Map();
    }

    recordRequest(module, type, duration, success) {
        if (!this.stats.has(module)) {
            this.stats.set(module, {
                requests: 0,
                errors: 0,
                totalDuration: 0,
                cacheHits: 0,
                cacheMisses: 0,
                lastRequest: Date.now()
            });
        }

        const stats = this.stats.get(module);
        stats.requests++;
        stats.totalDuration += duration;
        stats.lastRequest = Date.now();

        if (!success) stats.errors++;
        if (type === 'cache_hit') stats.cacheHits++;
        if (type === 'cache_miss') stats.cacheMisses++;
    }

    getStats(module) {
        return this.stats.get(module) || null;
    }

    getAllStats() {
        return Object.fromEntries(this.stats);
    }
}

const monitor = new AutocompleteMonitor();

// 快取管理
class AutocompleteCache {
    constructor() {
        this.cache = new Map();
        this.searchCache = new Map();
        setInterval(() => this.cleanup(), 60_000).unref(); // 每分鐘清理一次
    }

    set(key, value, ttl = CACHE_CONFIG.TTL) {
        this.cache.set(key, {
            value,
            expires: Date.now() + ttl
        });

        // 限制快取大小
        if (this.cache.size > CACHE_CONFIG.MAX_SIZE) {
            const firstKey = this.cache.keys().next().value;
            this.cache.delete(firstKey);
        }
    }

    get(key) {
        const item = this.cache.get(key);
        if (!item) return null;

        if (Date.now() > item.expires) {
            this.cache.delete(key);
            return null;
        }

        return item.value;
    }

    setSearch(key, value, ttl = CACHE_CONFIG.SEARCH_TTL) {
        this.searchCache.set(key, {
            value,
            expires: Date.now() + ttl
        });

        // 限制搜尋快取大小
        if (this.searchCache.size > CACHE_CONFIG.MAX_SEARCH_CACHE) {
            const firstKey = this.searchCache.keys().next().value;
            this.searchCache.delete(firstKey);
        }
    }

    getSearch(key) {
        const item = this.searchCache.get(key);
        if (!item) return null;

        if (Date.now() > item.expires) {
            this.searchCache.delete(key);
            return null;
        }

        return item.value;
    }

    cleanup() {
        const now = Date.now();

        // 清理過期快取
        for (const [key, item] of this.cache.entries()) {
            if (now > item.expires) {
                this.cache.delete(key);
            }
        }

        for (const [key, item] of this.searchCache.entries()) {
            if (now > item.expires) {
                this.searchCache.delete(key);
            }
        }
    }

    clear() {
        this.cache.clear();
        this.searchCache.clear();
    }
}

const cache = new AutocompleteCache();

// 動態註冊自動完成模組
const registerAutocompleteModules = () => {
    const rollDir = path.join(process.cwd(), 'roll');
    const files = fs.readdirSync(rollDir);

    const ignoredFiles = ['z_', 'rollbase', 'demo', 'export', 'forward', 'help', 'init', 'request-rolling', 'token', 'edit'];

    for (const file of files) {
        if (file.endsWith('.js') && !ignoredFiles.some(prefix => file.startsWith(prefix))) {
            try {
                const modulePath = path.join(rollDir, file);
                const commandModule = require(modulePath);

                // 檢查模組是否有自動完成功能
                if (commandModule.autocomplete && typeof commandModule.autocomplete === 'object') {
                    const moduleName = commandModule.autocomplete.moduleName || file.replace('.js', '');
                    autocompleteModules[moduleName] = commandModule.autocomplete;
                    //console.log(`[www] Registered autocomplete module: ${moduleName}`);
                }

                // 檢查模組是否有其他自動完成功能（如招式自動完成）
                for (const key of Object.keys(commandModule)) {
                    if (key.endsWith('Autocomplete') && typeof commandModule[key] === 'object') {
                        const moduleName = commandModule[key].moduleName || key;
                        autocompleteModules[moduleName] = commandModule[key];
                        //console.log(`[www] Registered autocomplete module: ${moduleName}`);
                    }
                }
            } catch (error) {
                console.error(`[Web Server] Failed to register autocomplete module from ${file}:`, error);
            }
        }
    }
};

function pickSlashLocalizedField(item, locale, field) {
    if (!item || typeof item !== 'object') {
        return '';
    }
    const locMapKey = field === 'name' ? 'name_localizations' : 'description_localizations';
    if (locale !== i18n.DEFAULT_LOCALE && item[locMapKey] && typeof item[locMapKey] === 'object') {
        const discordLocale = i18n.toDiscordLocale(locale);
        return item[locMapKey][discordLocale] || item[locMapKey]['en-US'] || item[field];
    }
    return item[field];
}

function getBuilderSlashOptionMeta(cmd, subcommandName, optionName) {
    const data = cmd?.data;
    if (!data?.options) {
        return null;
    }
    const rootOptions = typeof data.options.find === 'function'
        ? data.options
        : [...(data.options.values?.() ?? data.options)];
    if (subcommandName) {
        const sub = rootOptions.find((o) => o.name === subcommandName);
        const subOptions = sub?.options
            ? (typeof sub.options.find === 'function' ? sub.options : [...(sub.options.values?.() ?? sub.options)])
            : [];
        return subOptions.find((o) => o.name === optionName) ?? null;
    }
    return rootOptions.find((o) => o.name === optionName) ?? null;
}

function mapSlashOptionsForWeb(rawOptions, cmd, locale, t, subcommandName = null) {
    return (rawOptions || []).map((option) => {
        const localized = {
            ...option,
            description: pickSlashLocalizedField(option, locale, 'description')
        };
        if (Array.isArray(option.choices)) {
            localized.choices = option.choices.map((choice) => ({
                ...choice,
                name: pickSlashLocalizedField(choice, locale, 'name')
            }));
        }
        const builderOpt = getBuilderSlashOptionMeta(cmd, subcommandName, option.name);
        if (builderOpt?.autocompleteModule) {
            localized.autocomplete = {
                enabled: true,
                module: builderOpt.autocompleteModule || 'default',
                searchFields: builderOpt.autocompleteSearchFields || ['display', 'value'],
                limit: builderOpt.autocompleteLimit || 8,
                minQueryLength: builderOpt.autocompleteMinQueryLength || 1,
                placeholder: localized.description,
                noResultsText: resolveAutocompleteNoResultsText(builderOpt, t)
            };
        }
        return localized;
    });
}

function resolveAutocompleteNoResultsText(option, t) {
    if (option.autocompleteNoResultsKey) {
        return t(option.autocompleteNoResultsKey);
    }
    return option.autocompleteNoResultsText || t('www.busstop.autocomplete_no_results');
}

function mount(www) {
    registerAutocompleteModules();

    // Local bot endpoint for personal room (no broadcasting/records)
    www.get('/api/local', async (req, res) => {
        if (await rejectIfApiRateLimited(req, res)) return;
        try {
            const q = (req && req.query && typeof req.query.msg === 'string') ? req.query.msg : '';
            if (!q) {
                res.writeHead(200, { 'Content-type': 'application/json' });
                res.end(String.raw`{"message":""}`);
                return;
            }

            const mainMsg = q.match(MESSAGE_SPLITOR);
            let rplyVal = {};
            if (mainMsg && mainMsg.length > 0) {
                // Same findRollList gate as /api + WWW socket — skip Worker/EXP for non-commands.
                if (!parseRouter.shouldSkipLocalFindRollList('Local')) {
                    const target = await analytics.findRollList(
                        q.match(MESSAGE_SPLITOR)
                    );
                    if (!target) {
                        res.writeHead(200, { 'Content-type': 'application/json' });
                        res.end(String.raw`{"message":""}`);
                        return;
                    }
                }
                const processedInput = mainMsg.join(' ');
                const locale = resolveWwwLocale(req);
                rplyVal = await parseRouter.parseInput({
                    inputStr: processedInput,
                    botname: "Local",
                    locale,
                    t: i18n.createTranslator(locale)
                });
            }
            if (rplyVal?.deferred) {
                res.writeHead(200, { 'Content-type': 'application/json' });
                res.end(String.raw`{"message":"","deferred":true}`);
                return;
            }
            if (!rplyVal || !rplyVal.text) rplyVal = { text: '' };
            res.writeHead(200, { 'Content-type': 'application/json' });
            res.end(`{"message":"${jsonEscape(rplyVal.text)}"}`);
        } catch (error) {
            console.error('[Web Server] Error in /api/local:', error.message);
            res.writeHead(200, { 'Content-type': 'application/json' });
            res.end(String.raw`{"message":""}`);
        }
    });

    www.get('/api/dice-commands', async (req, res) => {
        if (await rejectIfApiRateLimited(req, res)) return;
        await i18n.init();
        const locale = resolveWwwLocale(req);
        const t = i18n.createTranslator(locale);
        const i18nParams = { locale, t };
        const rollDir = path.join(process.cwd(), 'roll');
        const files = fs.readdirSync(rollDir);
        const commandsData = [];

        const ignoredFiles = ['z_', 'rollbase', 'demo', 'export', 'forward', 'help', 'init', 'request-rolling', 'token', 'edit'];

        for (const file of files) {
            if (file.endsWith('.js') && !ignoredFiles.some(prefix => file.startsWith(prefix))) {
                try {
                    const modulePath = path.join(rollDir, file);
                    const commandModule = require(modulePath);

                    if (commandModule.webCommand !== false && commandModule.discordCommand && commandModule.gameName && commandModule.getHelpMessage) {
                        const gameName = commandModule.gameName(i18nParams);
                        const helpMessage = await commandModule.getHelpMessage(i18nParams);
                        const commands = [];

                        for (const cmd of commandModule.discordCommand) {
                            const commandJson = i18n.enrichSlashCommandLocalizations(cmd.data.toJSON());
                            const subcommands = commandJson.options ? commandJson.options.filter(opt => opt.type === 1) : [];

                            if (subcommands.length > 0) {
                                for (const sub of subcommands) {
                                    const mockInteraction = {
                                        options: {
                                            getSubcommand: () => sub.name,
                                            getString: (name) => {
                                                return sub.options?.find(o => o.name === name)
                                                    ? `PLACEHOLDER_STRING_${name}`
                                                    : null;
                                            },
                                            getInteger: (name) => {
                                                return sub.options?.find(o => o.name === name)
                                                    ? `PLACEHOLDER_INTEGER_${name}`
                                                    : null;
                                            },
                                            getBoolean: () => {
                                                return false;
                                            },
                                            getNumber: (name) => {
                                                return sub.options?.find(o => o.name === name)
                                                    ? `PLACEHOLDER_NUMBER_${name}`
                                                    : null;
                                            },
                                        }
                                    };

                                    try {
                                        const executeTemplate = await cmd.execute(mockInteraction);

                                        const optionsWithAutocomplete = mapSlashOptionsForWeb(
                                            sub.options,
                                            cmd,
                                            locale,
                                            t,
                                            sub.name
                                        );

                                        commands.push({
                                            json: {
                                                name: `${commandJson.name}_${sub.name}`,
                                                description: pickSlashLocalizedField(sub, locale, 'description'),
                                                options: optionsWithAutocomplete
                                            },
                                            execute: executeTemplate,
                                            flagMap: cmd.flagMap || {}
                                        });
                                    } catch { /* Ignore errors in mock execution */ }
                                }
                            } else {
                                const mockInteraction = {
                                    options: {
                                        getSubcommand: () => null,
                                        getString: (name) => {
                                            return commandJson.options?.find(o => o.name === name)
                                                ? `PLACEHOLDER_STRING_${name}`
                                                : null;
                                        },
                                        getInteger: (name) => {
                                            return commandJson.options?.find(o => o.name === name)
                                                ? `PLACEHOLDER_INTEGER_${name}`
                                                : null;
                                        },
                                        getBoolean: () => {
                                            return false;
                                        },
                                        getNumber: (name) => {
                                            return commandJson.options?.find(o => o.name === name)
                                                ? `PLACEHOLDER_NUMBER_${name}`
                                                : null;
                                        },
                                    }
                                };
                                try {
                                    const executeTemplate = await cmd.execute(mockInteraction);

                                    const optionsWithAutocomplete = mapSlashOptionsForWeb(
                                        commandJson.options,
                                        cmd,
                                        locale,
                                        t
                                    );

                                    commands.push({
                                        json: {
                                            ...commandJson,
                                            description: pickSlashLocalizedField(commandJson, locale, 'description'),
                                            options: optionsWithAutocomplete
                                        },
                                        execute: executeTemplate,
                                        flagMap: cmd.flagMap || {}
                                    });
                                } catch { /* Ignore errors in mock execution */ }
                            }
                        }

                        commandsData.push({
                            fileName: file,
                            gameName: gameName,
                            helpMessage: helpMessage,
                            commands: commands
                        });
                    }
                } catch (error) {
                    console.error(`[Web Server] Error processing file ${file}:`, error);
                }
            }
        }

        res.json(commandsData);
    });

    www.get('/api/autocomplete/:module', async (req, res) => {
        const startTime = Date.now();
        const { module } = req.params;
        const { q, limit = 10 } = req.query;
        const t = getWwwT(req);

        // 檢查速率限制
        if (await checkRateLimit('api', req.ip)) {
            monitor.recordRequest(module, 'rate_limited', Date.now() - startTime, false);
            res.status(429).json({ error: t('www.api.rate_limit') });
            return;
        }

        if (!autocompleteModules[module]) {
            monitor.recordRequest(module, 'not_found', Date.now() - startTime, false);
            return res.status(404).json({ error: t('www.api.module_not_found') });
        }

        try {
            const moduleConfig = autocompleteModules[module];
            const limitNum = Math.min(Number.parseInt(limit, 10), 50); // 限制最大結果數
            let results;

            if (q && q.trim().length > 0) {
                // 搜尋請求
                const searchKey = `${module}:search:${q.trim()}:${limitNum}`;
                const cachedResults = cache.getSearch(searchKey);

                if (cachedResults) {
                    monitor.recordRequest(module, 'cache_hit', Date.now() - startTime, true);
                    return res.json(cachedResults);
                }

                monitor.recordRequest(module, 'cache_miss', 0, true);
                results = await moduleConfig.search(q.trim(), limitNum);

                // 快取搜尋結果
                const transformed = results.map(moduleConfig.transform);
                cache.setSearch(searchKey, transformed);
                res.json(transformed);
            } else {
                // 獲取所有數據請求
                const dataKey = `${module}:data:${limitNum}`;
                const cachedData = cache.get(dataKey);

                if (cachedData) {
                    monitor.recordRequest(module, 'cache_hit', Date.now() - startTime, true);
                    return res.json(cachedData);
                }

                monitor.recordRequest(module, 'cache_miss', 0, true);
                results = await moduleConfig.getData();
                results = results.slice(0, limitNum);

                // 快取數據
                const transformed = results.map(moduleConfig.transform);
                cache.set(dataKey, transformed);
                res.json(transformed);
            }

            monitor.recordRequest(module, 'success', Date.now() - startTime, true);
        } catch (error) {
            console.error('[Web Server] Autocomplete search error:', error);
            monitor.recordRequest(module, 'error', Date.now() - startTime, false);
            res.status(500).json({ error: t('www.api.search_failed') });
        }
    });
}

module.exports = { mount };
