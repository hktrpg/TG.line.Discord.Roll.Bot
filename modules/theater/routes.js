'use strict';
const { createHash, randomInt } = require('node:crypto');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const express = require('express');
const mongoose = require('mongoose');
const { RateLimiterMemory } = require('rate-limiter-flexible');
const formats = require('../../views/scripts/theater/formats.json');
const { active, collections, enabled, lineOrigin, token } = require('./delivery');

const { mountAccount, authenticate, cardTarget } = require('./account');

const root = path.resolve(__dirname, '../../views');
const hash = (key) => createHash('sha256').update(key).digest('hex');
const after = (seconds) => new Date(Date.now() + seconds * 1000);
function check(condition, statusCode, message) {
    if (!condition) throw Object.assign(new Error(message), { statusCode, publicMessage: message });
}

let systems;
function listSystems() {
    systems ??= new (require('bcdice').DynamicLoader)()
        .listAvailableGameSystems()
        .map(({ id, name }) => ({ id, name }));
    return systems;
}

let workers = 0;
async function roll(body) {
    if (body.engine === 'physical') {
        const { sides, count } = body;
        check(
            Number.isInteger(sides) &&
                sides >= 2 &&
                sides <= 100 &&
                Number.isInteger(count) &&
                count >= 1 &&
                count <= 20,
            400,
            '請選 D2 至 D100，每次可擲 1 至 20 粒。',
        );
        const dice = Array.from({ length: count }, () => ({ sides, value: randomInt(1, sides + 1) }));
        const values = dice.map((d) => d.value);
        return {
            dice,
            secret: body.secret === true,
            count,
            text:
                count +
                'D' +
                sides +
                ' → ' +
                values.join(' + ') +
                (count > 1 ? ' = ' + values.reduce((a, b) => a + b, 0) : ''),
        };
    }
    const { system, command } = body;
    check(
        body.engine === 'bc' &&
            listSystems().some((s) => s.id === system) &&
            typeof command === 'string' &&
            command.trim() &&
            command.length <= 80 &&
            !/\d{5}/.test(command),
        400,
        '請選 BCDice 系統並檢查指令長度。',
    );
    check(workers < 2, 429, 'BCDice 忙碌，請稍後再試。');
    workers++;
    let timer, worker;
    try {
        worker = new Worker(path.join(__dirname, 'bcdice-worker.js'), {
            workerData: { system, command },
            resourceLimits: { maxOldGenerationSizeMb: 80 },
            env: {},
        });
        const result = await new Promise((resolve, reject) => {
            timer = setTimeout(() => resolve(null), 4000);
            worker.once('message', resolve);
            worker.once('error', reject);
            worker.once('exit', () => resolve(null));
        });
        check(result, 422, '系統未能解析指令、結果過長或超過 4 秒處理時限。');
        return { ...result, secret: result.secret || body.secret === true };
    } finally {
        clearTimeout(timer);
        await worker?.terminate();
        workers--;
    }
}

function limit(points, duration, global = false) {
    const limiter = new RateLimiterMemory({ points, duration });
    return async (req, res, next) => {
        try {
            await limiter.consume(global ? 'server' : req.ip);
        } catch (error) {
            const seconds = Math.ceil(error.msBeforeNext / 1000);
            return res
                .status(429)
                .set('Retry-After', String(seconds))
                .json({ error: '請於 ' + seconds + ' 秒後再試。' });
        }
        next();
    };
}

function mountTheater(app, getDb = () => mongoose.connection.db) {
    const threeRoot = path.resolve(path.dirname(require.resolve('three')), '..');
    for (const file of [
        'build/three.module.js',
        'build/three.core.js',
        'examples/jsm/loaders/GLTFLoader.js',
        'examples/jsm/loaders/OBJLoader.js',
        'examples/jsm/utils/SkeletonUtils.js',
        'examples/jsm/utils/BufferGeometryUtils.js',
    ]) {
        app.get('/theater-vendor/' + file, (req, res) => res.sendFile(path.join(threeRoot, file)));
    }
    const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
    for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
        app.get('/theater-pdf/' + file, (req, res) =>
            res.type('application/javascript').sendFile(path.join(pdfRoot, 'build', file)),
        );
    }
    for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
        app.use('/theater-pdf/' + folder, express.static(path.join(pdfRoot, folder), { index: false }));
    }
    // glTF buffers and embedded textures are decoded through local data/blob fetches.
    const theaterPolicy = require('helmet').contentSecurityPolicy({
        directives: {
            ...require('../config/csp'),
            connectSrc: ["'self'", 'data:', 'blob:'],
            mediaSrc: ["'self'", 'blob:'],
            fontSrc: ["'self'", 'blob:', 'data:'],
        },
    });
    app.get(['/theater', '/theater.html'], theaterPolicy, (req, res) =>
        res.sendFile(path.join(root, 'theater.html')),
    );
    const api = express.Router();
    app.use('/api/theater', api);
    api.use((req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    });
    const route = (handler) => (req, res, next) =>
        Promise.resolve()
            .then(() => handler(req, res))
            .catch(next);
    api.get(
        '/systems',
        route((req, res) => res.json(listSystems())),
    );
    api.post(
        '/roll',
        limit(45, 60),
        express.json({ limit: '2kb' }),
        route(async (req, res) => res.json(await roll(req.body || {}))),
    );

    let ready;
    api.use((req, res, next) => {
        const db = getDb();
        if (!db) return res.status(503).json({ error: '劇場資料庫暫時離線。' });
        const c = collections(db);
        ready ??= Promise.all([
            ...Object.values(c).map((collection) =>
                collection.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            ),
            c.jobs.createIndex({ platform: 1, state: 1, deadline: 1 }),
            c.jobs.createIndex({ media: 1 }),
        ]).catch((error) => {
            ready = null;
            throw error;
        });
        req.theater = c;
        ready.then(() => next(), next);
    });
    mountAccount(api, { route, limit, check, getDb });
    api.post(
        '/rooms',
        limit(12, 3600),
        limit(60, 3600, true),
        route(async (req, res) => {
            const id = token(),
                key = token(),
                expires = after(6 * 3600);
            await req.theater.rooms.insertOne({
                _id: id,
                owner: hash(key),
                frames: [],
                revision: 0,
                expires,
            });
            res.status(201).json({ id, key, expires });
        }),
    );
    const view = (req) => ({ _id: req.params.id, ...active() });
    api.get(
        '/rooms/:id',
        limit(6000, 60),
        route(async (req, res) => {
            const room = await req.theater.rooms.findOne(view(req), {
                projection: {
                    'frames.id': 1,
                    'frames.name': 1,
                    'frames.particle': 1,
                    'frames.transition': 1,
                    'frames.seconds': 1,
                    revision: 1,
                },
            });
            check(room, 404, '劇場已關閉或連結已過期。');
            res.json({ frames: room.frames, revision: room.revision });
        }),
    );
    function image(res, frame) {
        check(frame?.image, 404, '畫面已過期。');
        res.type('jpeg').send(Buffer.from(frame.image, 'base64'));
    }
    api.get(
        '/rooms/:id/frames/:frame',
        limit(600, 60),
        route(async (req, res) => {
            const room = await req.theater.rooms.findOne(
                { ...view(req), 'frames.id': req.params.frame },
                { projection: { 'frames.$': 1 } },
            );
            image(res, room?.frames?.[0]);
        }),
    );
    api.get(
        '/image/:media',
        route(async (req, res) => {
            image(
                res,
                await req.theater.jobs.findOne({ media: req.params.media, platform: 'Line', ...active() }),
            );
        }),
    );

    const owner = (req) => ({
        ...view(req),
        owner: hash(req.get('Authorization')?.replace(/^Bearer /, '') || ''),
    });
    api.use('/rooms/:id', (req, res, next) => {
        req.theater.rooms
            .findOne(owner(req), { projection: { _id: 1 } })
            .then(
                (room) =>
                    room
                        ? next()
                        : res.status(403).json({ error: '需要有效的 GM 權限，請檢查劇場是否到期。' }),
                next,
            );
    });
    api.post(
        '/rooms/:id/close',
        route(async (req, res) => {
            await req.theater.rooms.deleteOne(owner(req));
            res.json({ closed: true });
        }),
    );
    const upload = [
        limit(40, 60),
        limit(120, 60, true),
        express.raw({ type: 'image/jpeg', limit: '900kb', inflate: false }),
    ];
    async function snapshot(req) {
        try {
            const input = req.body;
            if (!Buffer.isBuffer(input) || input[0] !== 255 || input[1] !== 216)
                throw new Error('invalid signature');
            const sharp = require('sharp')(input, { limitInputPixels: 1280 * 720 });
            const info = await sharp.metadata();
            const supported = Object.values(formats).some(([w, h]) => info.width === w && info.height === h);
            if (info.format !== 'jpeg' || !supported) throw new Error('invalid size');
            const data = await sharp.jpeg({ quality: 85 }).toBuffer();
            if (data.length > 800 * 1024) throw new Error('excess bytes');
            return data.toString('base64');
        } catch {
            check(false, 422, '請使用劇場支援的 JPEG 尺寸。');
        }
    }
    api.post(
        '/rooms/:id/publish',
        ...upload,
        route(async (req, res) => {
            const frame = {
                id: token(),
                image: await snapshot(req),
                name: String(req.query.name || '').slice(0, 60),
                particle: ['stars', 'rain', 'snow', 'embers'].includes(req.query.particle)
                    ? req.query.particle
                    : 'none',
                transition: ['fade', 'slide', 'cut'].includes(req.query.transition)
                    ? req.query.transition
                    : 'fade',
                seconds: Math.min(90, Math.max(2, Number(req.query.seconds) || 6)),
            };
            const result = await req.theater.rooms.updateOne(
                { ...owner(req), revision: Number(req.query.revision) },
                { $inc: { revision: 1 }, $push: { frames: { $each: [frame], $slice: -12 } } },
            );
            check(result.matchedCount, 409, '發佈版本已變更，請重新檢查玩家畫面再發佈。');
            res.json({ id: frame.id, revision: Number(req.query.revision) + 1 });
        }),
    );
    api.use('/rooms/:id', (req, res, next) =>
        enabled()
            ? next()
            : res.status(503).json({ error: '頻道傳圖未啟用，請設定 THEATER_CHANNELS_ENABLED。' }),
    );
    api.post(
        '/rooms/:id/pair',
        limit(20, 600),
        route(async (req, res) => {
            const pair = token().slice(0, 16);
            await req.theater.rooms.updateOne(owner(req), { $set: { pair, pairExpires: after(300) } });
            res.json({ pair });
        }),
    );
    api.get(
        '/rooms/:id/targets',
        route(async (req, res) => {
            res.json(
                await req.theater.targets
                    .find(
                        { room: req.params.id, ...active() },
                        { projection: { key: 1, label: 1, platform: 1, _id: 0 } },
                    )
                    .toArray(),
            );
        }),
    );
    api.post(
        '/rooms/:id/send/:target/:request',
        limit(10, 60),
        ...upload,
        route(async (req, res) => {
            const { id: room, request, target } = req.params;
            check(/^[a-f\d-]{36}$/.test(request), 400, '傳送識別碼無效。');
            let channel, account;
            if (target.startsWith('card-')) {
                account = await authenticate(getDb(), req.get('X-Card-Token'));
                check(account, 401, '請重新登入角色卡帳戶。');
                channel = await cardTarget(getDb(), account._id, target);
            } else {
                channel = await req.theater.targets.findOne({ key: target, room, ...active() });
            }
            check(channel, 403, '頻道未配對或授權已過期。');
            if (channel.platform === 'Line') {
                try {
                    lineOrigin();
                } catch {
                    check(false, 503, 'LINE 需要設定 THEATER_PUBLIC_ORIGIN 為劇場公開的 HTTPS 網址。');
                }
            }
            const data = await snapshot(req);
            const job = {
                _id: room + request,
                platform: channel.platform,
                ...(account && { accountId: account._id, channelId: channel.channel }),
                target,
                room,
                state: 'queued',
                image: data,
                media: token(),
                digest: hash(data),
                expires: after(3600),
                deadline: after(40),
            };
            try {
                await req.theater.jobs.insertOne(job);
            } catch (error) {
                if (error.code !== 11_000) throw error;
                check(
                    await req.theater.jobs.findOne({ _id: job._id, digest: job.digest, target }),
                    409,
                    '傳送識別碼已使用。',
                );
            }
            res.status(202).json({ request });
        }),
    );
    api.get(
        '/rooms/:id/status/:request',
        route(async (req, res) => {
            const job = await req.theater.jobs.findOne(
                { _id: req.params.id + req.params.request, room: req.params.id, ...active() },
                { projection: { state: 1, reason: 1, deadline: 1, started: 1 } },
            );
            check(job, 404, '找不到傳送紀錄。');
            if (job.state === 'queued' && job.deadline < new Date())
                return res.json({
                    state: 'failed',
                    reason: 'Gateway 40 秒內未接手，請檢查 Bot 的傳圖設定。',
                });
            if (job.state === 'sending' && Date.now() - job.started > 30_000)
                return res.json({ state: 'unknown', reason: '傳送結果未確認，請查看頻道。' });
            res.json({ state: job.state, reason: job.reason });
        }),
    );
    api.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        if (err.statusCode === 413 && req.path.startsWith('/account/projects/'))
            return res.status(413).json({ error: '雲端專案上限為 12 MiB。' });
        res.status(err.statusCode || 503).json({
            error:
                err.publicMessage ||
                (err.statusCode === 413 ? '圖片超過 900 KiB。' : '劇場服務暫時無法處理請求。'),
        });
    });
}
module.exports = { mountTheater, roll };
