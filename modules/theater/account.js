'use strict';
const express = require('express');
const {
    Types: { ObjectId },
} = require('mongoose');

const channelIds = {
    Discord: /^\d+$/,
    Telegram: /^-\d+$/,
    Line: /^[CR][\da-f]{32}$/i,
    Whatsapp: /^[\d-]+@g\.us$/,
};

async function authenticate(db, token) {
    if (!token) return null;
    const { valid, data } = require('../../utils/security').validateJWTAuth({ token });
    if (!valid || !ObjectId.isValid(data.userId)) return null;
    return db
        .collection('accountpws')
        .findOne(
            { _id: new ObjectId(data.userId), userName: data.userName },
            { projection: { userName: 1, channel: 1 } },
        );
}

// Use the card subdocument ID as the selector. Never accept platform IDs from a browser.
async function channels(db, account) {
    const registered = (account.channel || []).filter(
        ({ _id, id, botname }) => _id && Object.hasOwn(channelIds, botname) && channelIds[botname].test(id),
    );
    if (registered.length === 0) return [];
    const allowed = await db
        .collection('allowrollings')
        .find({ id: { $in: registered.map((c) => c.id) } })
        .toArray();
    return registered
        .filter((c) => allowed.some((a) => a.id === c.id && a.botname === c.botname))
        .map((c) => ({
            key: 'card-' + c._id,
            platform: c.botname,
            channel: c.id,
            label: (c.titleName ? c.titleName.slice(0, 60) + ' · ' : '') + c.id,
        }));
}

async function cardTarget(db, accountId, key) {
    const account = await db
        .collection('accountpws')
        .findOne({ _id: accountId }, { projection: { channel: 1 } });
    if (!account) return null;
    const targets = await channels(db, account);
    return targets.find((channel) => channel.key === key);
}

// Keep only the public result's face values and appearance. No commands, assets or project data.
function rollSnapshot(roll) {
    if (!roll || roll.secret || !Array.isArray(roll.dice) || roll.dice.length > 20) return null;
    const { style, display, showBackground, showTitle, showText } = roll;
    if (
        !Number.isInteger(style) ||
        style < 0 ||
        style > 9 ||
        !['physical', 'text'].includes(display) ||
        ![showBackground, showTitle, showText].every((v) => typeof v === 'boolean')
    )
        return null;
    const dice = [];
    for (const face of roll.dice) {
        const { sides, value } = face || {};
        if (
            !Number.isInteger(sides) ||
            sides < 2 ||
            sides > 100 ||
            !Number.isInteger(value) ||
            value < 1 ||
            value > sides
        )
            return null;
        dice.push({ sides, value });
    }
    return { dice, style, display, showBackground, showTitle, showText };
}

function mountAccount(api, { route, limit, check, getDb }) {
    const small = express.json({ limit: '12kb' });
    const history = () => getDb().collection('theaterHistory');
    const saves = () => getDb().collection('theaterProjects');
    api.post(
        '/login',
        limit(10, 300),
        small,
        route(async (req, res) => {
            const security = require('../../utils/security');
            const credentials = security.validateCredentials(req.body);
            const error = '角色卡帳戶或密碼錯誤。';
            check(credentials.valid, 401, error);
            const { userName, userPassword } = credentials.data;
            const account = await getDb()
                .collection('accountpws')
                .findOne({ userName }, { projection: { password: 1 } });
            check(account && (await security.verifyPassword(userPassword, account.password)), 401, error);
            const token = security.generateToken({ id: String(account._id), userName });
            res.json({ token });
        }),
    );

    api.use('/account', limit(120, 60), (req, res, next) => {
        const token = req.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
        authenticate(getDb(), token).then((account) => {
            if (!account) return res.status(401).json({ error: '請重新登入角色卡帳戶。' });
            req.account = account;
            next();
        }, next);
    });
    api.get(
        '/account',
        route(async (req, res) => {
            const { _id, userName } = req.account;
            const [targets, log, projects] = await Promise.all([
                channels(getDb(), req.account),
                history().findOne({ _id }),
                saves()
                    .find(
                        {
                            _id: { $in: Array.from({ length: 5 }, (_, i) => _id + '/' + (i + 1)) },
                            owner: _id,
                        },
                        { projection: { _id: 0, slot: 1, name: 1, date: 1, version: 1 } },
                    )
                    .sort({ slot: 1 })
                    .toArray(),
            ]);
            res.json({
                userName,
                projects,
                history: log?.entries || [],
                targets: targets.map(({ key, platform, label }) => ({ key, platform, label })),
            });
        }),
    );
    api.post(
        '/account/history',
        limit(60, 60),
        small,
        route(async (req, res) => {
            const { kind, text } = req.body || {};
            check(
                ['roll', 'publish', 'send'].includes(kind) &&
                    typeof text === 'string' &&
                    text.length <= 2000 &&
                    !req.body.secret,
                400,
                '無效紀錄。',
            );
            const entry = { kind, text, date: new Date() };
            if (req.body.roll !== undefined) {
                const roll = kind === 'roll' && rollSnapshot(req.body.roll);
                check(roll, 400, '無效紀錄。');
                entry.roll = roll;
            }
            await history().updateOne(
                { _id: req.account._id },
                { $push: { entries: { $each: [entry], $slice: -50 } } },
                { upsert: true },
            );
            res.json({ saved: true });
        }),
    );

    function slot(req) {
        check(/^[1-5]$/.test(req.params.slot), 400, '無效存檔位置。');
        return { _id: req.account._id + '/' + req.params.slot, owner: req.account._id };
    }
    api.get(
        '/account/projects/:slot',
        route(async (req, res) => {
            const saved = await saves().findOne(slot(req));
            check(saved, 404, '找不到存檔。');
            res.type('json').send(saved.json);
        }),
    );
    api.post(
        '/account/projects/:slot',
        limit(12, 60),
        express.text({ type: 'application/json', limit: '12mb', inflate: false }),
        route(async (req, res) => {
            const key = slot(req);
            let project;
            try {
                project = JSON.parse(req.body);
            } catch {
                check(false, 400, '專案格式無效。');
            }
            check(
                project?.version === 1 &&
                    typeof project.name === 'string' &&
                    project.name.length <= 60 &&
                    Array.isArray(project.scenes) &&
                    project.scenes.length > 0 &&
                    project.scenes.length <= 32,
                400,
                '專案格式無效。',
            );
            const previous = Number(req.query.version);
            check(Number.isSafeInteger(previous) && previous >= 0, 400, '無效存檔版本。');
            const record = {
                ...key,
                slot: Number(req.params.slot),
                date: new Date(),
                version: previous + 1,
                name: project.name,
                json: req.body,
            };
            const conflict = '存檔已更新，請重新整理。';
            if (previous === 0) {
                try {
                    await saves().insertOne(record);
                } catch (error) {
                    if (error.code === 11_000) check(false, 409, conflict);
                    throw error;
                }
            } else {
                const result = await saves().replaceOne({ ...key, version: previous }, record);
                check(result.matchedCount, 409, conflict);
            }
            res.json({ version: record.version });
        }),
    );
}
module.exports = { mountAccount, authenticate, cardTarget };
