'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const express = require('express');
const {
    WEEK,
    BUILTINS,
    check,
    choice,
    field,
    inviteCode,
    digest,
    collections,
    ensureIndexes,
    publicCampaign,
    rankTracks
} = require('./domain');
const {
    AUDIO,
    location,
    saveStream,
    MAX_UPLOAD,
    importUpload,
    runFFmpeg,
    sessionCues
} = require('./media');
const { pilot, queueTranscription } = require('./jobs');
const { sessionSchedule, nextSessions, scheduleFilter } = require('./schedule');

function mount(app, { getDb, identify, cards, rateLimit }) {
    const api = express.Router(),
        pages = path.join(__dirname, '../../views/campaigns');
    const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
    app.use('/campaigns/assets', express.static(pages, { index: false }));
    const art = { atlas: '09', night: '18', ember: '16', forest: '03' };
    app.get('/campaigns/cover/:name', (req, res) => {
        if (!Object.hasOwn(art, req.params.name)) return res.sendStatus(404);
        res.sendFile(path.join(__dirname, '../../assets/tarot', art[req.params.name] + '.jpg'));
    });
    app.get(['/campaigns', '/campaigns/share/:id'], (req, res) =>
        res.sendFile(path.join(pages, 'index.html'))
    );
    app.use('/campaigns/api', api);
    let indexed;
    api.use(
        wrap(async (req, res, next) => {
            res.set('Cache-Control', 'private, no-store');
            if (rateLimit) check(!(await rateLimit(req.ip)), 429, '請稍後再試');
            const db = getDb();
            check(db, 503, '資料庫尚未就緒');
            indexed ||= ensureIndexes(db).catch((error) => {
                indexed = undefined;
                throw error;
            });
            await indexed;
            req.c = collections(db);
            next();
        })
    );
    api.get(
        '/public/:id',
        wrap(async (req, res) => {
            const g = await req.c.campaigns.findOne({ _id: req.params.id, public: true });
            check(g, 404, '公開團頁不存在');
            const sessions = await req.c.sessions
                .find({ campaign: g._id, publicRecap: true })
                .sort({ date: -1 })
                .toArray();
            res.json(publicCampaign(g, sessions));
        })
    );
    api.use(
        wrap(async (req, res, next) => {
            let token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
            if (!token && req.method === 'GET' && /^\/media\/[\da-f-]+\/audio$/.test(req.path)) {
                token = /(?:^|;\s*)journal_media=([^;]+)/.exec(req.headers.cookie || '')?.[1];
            }
            req.account = token && (await identify(token));
            check(req.account, 401, '請使用 HKTRPG 帳號登入');
            req.uid = String(req.account._id);
            if (req.path === '/me')
                res.cookie('journal_media', token, {
                    httpOnly: true,
                    secure: req.secure || process.env.NODE_ENV === 'production',
                    sameSite: 'strict',
                    path: '/campaigns/api/media',
                    maxAge: 86_400_000
                });
            next();
        })
    );
    api.get(
        '/me',
        wrap(async (req, res) =>
            res.json({ name: req.account.userName, id: req.uid, cards: await cards(req.account.id) })
        )
    );
    api.post('/logout', (req, res) => {
        res.clearCookie('journal_media', { path: '/campaigns/api/media' });
        res.sendStatus(204);
    });
    api.get(
        '/groups',
        wrap(async (req, res) => {
            const groups = await req.c.campaigns
                .aggregate([
                    { $match: { members: req.uid } },
                    { $sort: { created: -1 } },
                    {
                        $lookup: {
                            from: req.c.sessions.collectionName,
                            localField: '_id',
                            foreignField: 'campaign',
                            pipeline: [
                                { $sort: { date: -1, startTime: -1, _id: 1 } },
                                { $limit: 1 },
                                { $project: { date: 1, title: 1, startTime: 1 } }
                            ],
                            as: 'latest'
                        }
                    },
                    {
                        $project: {
                            name: 1,
                            system: 1,
                            cover: 1,
                            status: 1,
                            owner: 1,
                            'characters.owner': 1,
                            'characters.name': 1,
                            latest: 1
                        }
                    }
                ])
                .toArray();
            const next = await nextSessions(
                req.c.sessions,
                groups.filter((g) => g.status === '進行中').map((g) => g._id)
            );
            res.json(
                groups.map((g) => ({
                    _id: g._id,
                    name: g.name,
                    system: g.system,
                    cover: g.cover,
                    status: g.status,
                    gm: g.owner === req.uid,
                    next: next.get(g._id) || null,
                    characters: g.characters.filter((c) => c.owner === req.uid).map((c) => c.name),
                    latest: g.latest[0] || null
                }))
            );
        })
    );
    api.post(
        '/groups',
        wrap(async (req, res) => {
            const g = {
                _id: randomUUID(),
                name: field(req.body.name),
                system: field(req.body.system, 80, false),
                cover: cover(req.body.cover),
                owner: req.uid,
                members: [req.uid],
                characters: [],
                status: '進行中',
                public: false,
                created: new Date()
            };
            await req.c.campaigns.insertOne(g);
            res.status(201).json({ id: g._id });
        })
    );
    api.post(
        '/join',
        wrap(async (req, res) => {
            const result = await req.c.campaigns.findOneAndUpdate(
                { 'invite.hash': digest(req.body.code), 'invite.until': { $gt: new Date() } },
                { $addToSet: { members: req.uid } },
                { projection: { _id: 1 } }
            );
            check(result, 404, '邀請碼無效或已到期');
            res.json({ id: result._id });
        })
    );
    api.use(
        '/groups/:g',
        wrap(async (req, res, next) => {
            req.group = await req.c.campaigns.findOne({ _id: req.params.g, members: req.uid });
            check(req.group, 404, '找不到這個團');
            req.gm = req.group.owner === req.uid;
            next();
        })
    );
    function gm(req) {
        check(req.gm, 403, '這項操作由 GM 管理');
    }
    function cover(value) {
        return choice(value || 'atlas', ['atlas', 'night', 'ember', 'forest']);
    }
    api.get(
        '/groups/:g',
        wrap(async (req, res) => {
            const g = req.group;
            const sessions = await req.c.sessions
                .find(
                    { campaign: g._id },
                    {
                        projection: {
                            title: 1,
                            date: 1,
                            startTime: 1,
                            attendees: 1,
                            published: 1,
                            publicRecap: 1
                        }
                    }
                )
                .sort({ date: -1, startTime: -1, _id: 1 })
                .toArray();
            const characters = g.characters.map(({ _id, name, bio, owner, card, shared, canPublish }) => ({
                _id,
                name,
                bio,
                mine: owner === req.uid,
                card: owner === req.uid ? card : undefined,
                shared,
                canPublish
            }));
            res.json({
                _id: g._id,
                name: g.name,
                system: g.system,
                cover: g.cover,
                status: g.status,
                gm: req.gm,
                public: g.public,
                pilot: pilot(g._id),
                characters,
                sessions
            });
        })
    );
    api.post(
        '/groups/:g/settings',
        wrap(async (req, res) => {
            gm(req);
            await req.c.campaigns.updateOne(
                { _id: req.group._id },
                {
                    $set: {
                        name: field(req.body.name),
                        system: field(req.body.system, 80, false),
                        status: choice(req.body.status, ['進行中', '暫停', '完結']),
                        cover: cover(req.body.cover),
                        public: req.body.public === true
                    }
                }
            );
            res.sendStatus(204);
        })
    );
    api.post(
        '/groups/:g/invite',
        wrap(async (req, res) => {
            gm(req);
            const code = inviteCode();
            await req.c.campaigns.updateOne(
                { _id: req.group._id },
                { $set: { invite: { hash: digest(code), until: new Date(Date.now() + WEEK) } } }
            );
            res.json({ code });
        })
    );
    api.post(
        '/groups/:g/characters',
        wrap(async (req, res) => {
            const card = field(req.body.card, 30, false);
            let name = field(req.body.name, 100, false);
            if (card) {
                const ownedCards = await cards(req.account.id);
                const owned = ownedCards.find((x) => String(x._id) === card);
                check(owned, 403, '只能連結自己的角色卡');
                name ||= owned.name;
            }
            const character = {
                _id: randomUUID(),
                owner: req.uid,
                card,
                name: field(name),
                bio: field(req.body.bio, 2000, false),
                canPublish: req.body.canPublish === true,
                shared: false
            };
            await req.c.campaigns.updateOne({ _id: req.group._id }, { $push: { characters: character } });
            res.status(201).json({ id: character._id });
        })
    );
    api.post(
        '/groups/:g/characters/:id/edit',
        wrap(async (req, res) => {
            const allow = req.body.canPublish === true;
            const changes = {
                'characters.$.name': field(req.body.name),
                'characters.$.bio': field(req.body.bio, 2000, false),
                'characters.$.canPublish': allow
            };
            if (!allow) changes['characters.$.shared'] = false;
            const result = await req.c.campaigns.updateOne(
                { _id: req.group._id, characters: { $elemMatch: { _id: req.params.id, owner: req.uid } } },
                { $set: changes }
            );
            check(result.matchedCount, 403, '只能編輯自己的角色');
            res.sendStatus(204);
        })
    );
    api.post(
        '/groups/:g/characters/:id/share',
        wrap(async (req, res) => {
            gm(req);
            const result = await req.c.campaigns.updateOne(
                {
                    _id: req.group._id,
                    characters: { $elemMatch: { _id: req.params.id, canPublish: true } }
                },
                { $set: { 'characters.$.shared': req.body.shared === true } }
            );
            check(result.matchedCount, 403, '角色擁有者尚未同意公開');
            res.sendStatus(204);
        })
    );
    api.post(
        '/groups/:g/sessions',
        wrap(async (req, res) => {
            gm(req);
            const schedule = sessionSchedule(req.body);
            const attendees = req.body.attendees || [];
            check(
                Array.isArray(attendees) &&
                    attendees.every((x) => req.group.characters.some((c) => c._id === x)),
                400,
                '出席角色無效'
            );
            const session = {
                _id: randomUUID(),
                campaign: req.group._id,
                ...schedule,
                scheduleRevision: 0,
                title: field(req.body.title),
                attendees,
                locale: choice(req.body.locale || 'zh-HK', ['zh-HK', 'zh-TW']),
                draft: '',
                published: '',
                publicRecap: false
            };
            await req.c.sessions.insertOne(session);
            res.status(201).json({ id: session._id });
        })
    );
    const base = '/groups/:g/sessions/:s';
    function attendance(scene, uid) {
        return {
            myRsvp: scene.rsvps?.[digest(uid)]?.status || '',
            rsvps: Object.values(scene.rsvps || {})
        };
    }
    api.use(
        base,
        wrap(async (req, res, next) => {
            req.scene = await req.c.sessions.findOne({ _id: req.params.s, campaign: req.group._id });
            check(req.scene, 404, '找不到這個場次');
            next();
        })
    );
    api.get(
        base,
        wrap(async (req, res) => {
            const s = req.scene,
                id = s._id;
            const [note, media, live] = await Promise.all([
                req.c.notes.findOne({ _id: id + ':' + req.uid }),
                req.c.media
                    .find(
                        { session: id, state: { $nin: ['importing', 'discarding', 'purging'] } },
                        {
                            projection: {
                                name: 1,
                                speaker: 1,
                                state: 1,
                                expires: 1,
                                duration: 1,
                                offset: 1,
                                error: 1,
                                failedStep: 1,
                                pending: 1,
                                linkedAudio: 1
                            }
                        }
                    )
                    .toArray(),
                req.c.live.findOne(
                    { session: id, expires: { $gt: new Date() } },
                    { projection: { channel: 1, recording: 1, playing: 1, notice: 1 } }
                )
            ]);
            res.json({
                _id: id,
                title: s.title,
                date: s.date,
                startTime: s.startTime || '',
                scheduleRevision: s.scheduleRevision ?? 0,
                ...attendance(s, req.uid),
                locale: s.locale,
                attendees: s.attendees,
                published: s.published,
                publicRecap: s.publicRecap,
                draft: req.gm ? s.draft : undefined,
                suggested: req.gm ? s.suggested : undefined,
                recapState: s.recapState,
                recapError: req.gm ? s.recapError : undefined,
                note: note?.text || '',
                media,
                live
            });
        })
    );
    api.post(
        base + '/schedule',
        wrap(async (req, res) => {
            gm(req);
            const schedule = sessionSchedule(req.body);
            const changed =
                schedule.date !== req.scene.date || schedule.startTime !== (req.scene.startTime || '');
            const update = { $set: schedule };
            if (changed) Object.assign(update, { $inc: { scheduleRevision: 1 }, $unset: { rsvps: '' } });
            const result = await req.c.sessions.updateOne(
                scheduleFilter(req.scene, req.body.revision),
                update
            );
            check(result.matchedCount, 409, '場次時間已更改，請重新整理後再試');
            res.sendStatus(204);
        })
    );
    api.post(
        base + '/rsvp',
        wrap(async (req, res) => {
            const status = choice(req.body.status, ['going', 'maybe', 'declined', '']);
            const key = 'rsvps.' + digest(req.uid);
            const update = status
                ? { $set: { [key]: { name: req.account.userName, status } } }
                : { $unset: { [key]: '' } };
            const scene = await req.c.sessions.findOneAndUpdate(
                scheduleFilter(req.scene, req.body.revision),
                update,
                {
                    returnDocument: 'after',
                    projection: { rsvps: 1 }
                }
            );
            check(scene, 409, '場次時間已更改，請重新整理後再回覆');
            res.json(attendance(scene, req.uid));
        })
    );
    api.post(
        base + '/note',
        wrap(async (req, res) => {
            await req.c.notes.updateOne(
                { _id: req.scene._id + ':' + req.uid },
                { $set: { text: field(req.body.text, 40_000, false) } },
                { upsert: true }
            );
            res.sendStatus(204);
        })
    );
    api.post(
        base + '/recap',
        wrap(async (req, res) => {
            gm(req);
            if (req.body.unshare === true) {
                await req.c.sessions.updateOne({ _id: req.scene._id }, { $set: { publicRecap: false } });
                return res.sendStatus(204);
            }
            const draft = field(req.body.draft, 60_000, false);
            const edit = { draft };
            if (req.body.publish === true)
                Object.assign(edit, { published: draft, publicRecap: req.body.public === true });
            await req.c.sessions.updateOne({ _id: req.scene._id }, { $set: edit });
            res.sendStatus(204);
        })
    );
    api.post(
        base + '/pair',
        wrap(async (req, res) => {
            gm(req);
            const code = inviteCode();
            await req.c.sessions.updateOne(
                { _id: req.scene._id },
                { $set: { pair: { hash: digest(code), until: new Date(Date.now() + 600_000) } } }
            );
            res.json({ code });
        })
    );
    api.post(
        base + '/import',
        wrap(async (req, res) => {
            gm(req);
            check(req.is('application/octet-stream'), 415, '請上傳檔案');
            const { count, hasCaptions } = await importUpload(
                req.c,
                req.scene,
                field(req.query.name, 240),
                field(req.query.speaker, 100, false),
                req
            );
            if (hasCaptions && pilot(req.group._id)) {
                await req.c.sessions.updateOne(
                    { _id: req.scene._id },
                    { $set: { autoRecapAt: new Date() } }
                );
            }
            res.status(201).json({ count });
        })
    );
    api.get(
        base + '/cues',
        wrap(async (req, res) => {
            const offset = Number(req.query.offset || 0);
            check(Number.isSafeInteger(offset) && offset >= 0, 400, '頁碼無效');
            res.json(await sessionCues(req.c, req.scene._id).skip(offset).limit(100).toArray());
        })
    );
    api.post(
        base + '/cues/:id',
        wrap(async (req, res) => {
            gm(req);
            const result = await req.c.cues.updateOne(
                { _id: req.params.id, session: req.scene._id },
                { $set: { text: field(req.body.text, 8000), speaker: field(req.body.speaker) } }
            );
            check(result.matchedCount, 404, '找不到這段發言');
            res.sendStatus(204);
        })
    );
    api.post(
        base + '/speaker/:id',
        wrap(async (req, res) => {
            gm(req);
            const speaker = field(req.body.speaker);
            const changes = { speaker };
            if (req.body.linkedAudio) {
                const track = await req.c.media.findOne({
                    _id: field(req.body.linkedAudio),
                    session: req.scene._id,
                    duration: { $gt: 0 }
                });
                check(track, 400, '請選擇此場次的音軌');
                changes.linkedAudio = track._id;
            }
            const result = await req.c.media.updateOne(
                {
                    _id: req.params.id,
                    session: req.scene._id,
                    state: { $in: ['uploaded', 'ready', 'caption', 'done', 'expired'] }
                },
                { $set: changes }
            );
            check(result.matchedCount, 409, '請等音軌處理完成');
            await req.c.cues.updateMany(
                { media: req.params.id, session: req.scene._id },
                { $set: { speaker } }
            );
            res.sendStatus(204);
        })
    );
    api.post(
        base + '/transcribe',
        wrap(async (req, res) => {
            gm(req);
            await queueTranscription(req.c, req.group._id, req.scene._id, req.body.ids);
            res.sendStatus(202);
        })
    );
    api.post(
        base + '/retry/:id',
        wrap(async (req, res) => {
            gm(req);
            const m = await req.c.media.findOne({
                _id: req.params.id,
                session: req.scene._id,
                state: 'failed',
                expires: { $gt: new Date() }
            });
            check(m && m.pending == null, 409, '請先核對 Azure 上次請求的用量');
            await req.c.media.updateOne(
                { _id: m._id, state: 'failed' },
                { $set: { state: m.failedStep === 'working' ? 'queued' : 'uploaded', error: '' } }
            );
            res.sendStatus(202);
        })
    );
    api.post(
        base + '/generate',
        wrap(async (req, res) => {
            gm(req);
            check(pilot(req.group._id), 403, '這個團尚未開放雲端回顧');
            check(await req.c.cues.findOne({ session: req.scene._id }), 409, '請先加入逐字稿');
            await req.c.sessions.updateOne(
                { _id: req.scene._id, recapState: { $nin: ['queued', 'writing'] } },
                { $set: { recapState: 'queued', recapError: '' } }
            );
            res.sendStatus(202);
        })
    );
    api.get(
        '/media/:id/audio',
        wrap(async (req, res, next) => {
            const m = await req.c.media.findOne({
                _id: req.params.id,
                expires: { $gt: new Date() },
                duration: { $gt: 0 }
            });
            check(
                m && (await req.c.campaigns.findOne({ _id: m.campaign, members: req.uid })),
                404,
                '找不到錄音或已到期'
            );
            res.type('audio/flac').sendFile(location(m._id, '.flac'), (err) => {
                if (err) next(err);
            });
        })
    );
    api.get(
        '/groups/:g/music',
        wrap(async (req, res) => {
            const tracks = [
                ...BUILTINS,
                ...(await req.c.music
                    .find(
                        { campaign: req.group._id },
                        { projection: { title: 1, era: 1, mood: 1, tension: 1 } }
                    )
                    .toArray())
            ];
            res.json(
                rankTracks(
                    tracks,
                    String(req.query.era || ''),
                    String(req.query.mood || ''),
                    Number(req.query.tension || 1)
                )
            );
        })
    );
    api.post(
        '/groups/:g/music',
        wrap(async (req, res) => {
            gm(req);
            const data = req.query,
                id = randomUUID(),
                source = location(id, '.source'),
                target = location(id, '.ogg');
            const track = {
                _id: id,
                campaign: req.group._id,
                title: field(data.title),
                era: field(data.era),
                mood: field(data.mood),
                tension: choice(Number(data.tension), [1, 2, 3, 4, 5])
            };
            check(
                AUDIO.has(path.extname(field(data.name, 240)).toLowerCase()) &&
                    req.is('application/octet-stream'),
                415,
                '音樂格式無效'
            );
            try {
                await saveStream(req, source, Math.min(MAX_UPLOAD, 64 * 1024 * 1024));
                await runFFmpeg([
                    '-protocol_whitelist',
                    'file,pipe',
                    '-format_whitelist',
                    'wav,flac,ogg,mp3,aac,mov',
                    '-i',
                    source,
                    '-vn',
                    '-map',
                    '0:a:0',
                    '-t',
                    '3600',
                    '-ar',
                    '48000',
                    '-c:a',
                    'libopus',
                    '-b:a',
                    '96k',
                    '-f',
                    'ogg',
                    target
                ]);
                await req.c.music.insertOne(track);
            } catch (error) {
                await fs.rm(target, { force: true });
                throw error;
            } finally {
                await fs.rm(source, { force: true });
            }
            res.status(201).json({ id });
        })
    );
    api.post(
        base + '/player',
        wrap(async (req, res) => {
            gm(req);
            const action = choice(req.body.action, ['play', 'pause', 'resume', 'stop', 'volume']);
            const cmd = { id: randomUUID(), action };
            if (action === 'play') {
                cmd.track = field(req.body.track, 80);
                check(
                    BUILTINS.some((t) => t._id === cmd.track) ||
                        (await req.c.music.findOne({ _id: cmd.track, campaign: req.group._id })),
                    404,
                    '找不到曲目'
                );
            }
            if (action === 'volume') {
                cmd.volume = Number(req.body.volume);
                check(
                    Number.isInteger(cmd.volume) && cmd.volume >= 0 && cmd.volume <= 100,
                    400,
                    '音量需為 0–100'
                );
            }
            const result = await req.c.live.updateOne(
                { session: req.scene._id, expires: { $gt: new Date() }, 'commands.31': { $exists: false } },
                { $push: { commands: cmd } }
            );
            check(result.matchedCount, 409, '請確認 Discord 語音已連接，稍後再試');
            res.sendStatus(202);
        })
    );
    api.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        if (!err.status) console.error('[campaign API]', err.name, err.code || '');
        res.status(err.status || 500).json({ error: err.status ? err.message : '操作失敗，請稍後再試' });
    });
}
module.exports = { mount };
