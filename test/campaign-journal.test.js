'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const Opus = require('opusscript');
jest.mock('@discordjs/voice', () => ({
    ...jest.requireActual('@discordjs/voice'),
    joinVoiceChannel: jest.fn(),
    entersState: jest.fn(async (connection) => connection)
}));
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const sharp = require('sharp');
const voice = require('@discordjs/voice');
const { mount } = require('../modules/campaign/router');
const { nextSessions } = require('../modules/campaign/schedule');
const { parseCaptions, rankTracks, BUILTINS, WEEK, collections } = require('../modules/campaign/domain');
const { importUpload, location, prune } = require('../modules/campaign/media');
const { workOnce, queueTranscription, azure, summarize } = require('../modules/campaign/jobs');
const { command, SpeakerTrack, runtime } = require('../modules/campaign/voice');

jest.setTimeout(100_000);

describe('campaign artwork', () => {
    test.each([
        ['illustrations', 1280, 640],
        ['posters', 800, 1200]
    ])(
        '%s includes a correctly sized WebP for every selectable number',
        async (collection, width, height) => {
            const dir = path.join(__dirname, '../views/campaigns', collection);
            const expected = Array.from(
                { length: 100 },
                (_, i) => String(i + 1).padStart(3, '0') + '.webp'
            );
            const names = await fs.readdir(dir);
            expect(names.filter((name) => name.endsWith('.webp')).sort()).toEqual(expected);
            for (const name of expected) {
                const metadata = await sharp(path.join(dir, name)).metadata();
                expect(metadata).toMatchObject({ format: 'webp', width, height });
            }
        }
    );
});

describe('Discord audio and scene selection', () => {
    test('keeps late arrivals and quiet gaps on the same session clock', () => {
        const saved = [];
        const track = new SpeakerTrack((wav, offset) => saved.push({ wav, offset }));
        const frame = Buffer.alloc(640, 1);
        track.append(frame, 12_000);
        track.append(frame, 12_500);
        track.append(frame, 75_200);
        track.flush();
        expect(saved.map((x) => x.offset)).toEqual([12_000, 75_200]);
        expect(saved[0].wav.readUInt32LE(40)).toBe(16_640);
        expect(saved[0].wav[1000]).toBe(0);
        expect(saved[1].wav.length).toBe(684);
    });
    test('registers explicit participant consent and withdrawal', () => {
        expect(command.toJSON().options.map((x) => x.name)).toEqual(
            expect.arrayContaining(['bind', 'record', 'consent', 'withdraw', 'end', 'status'])
        );
    });
    test('matches tension inside era and mood, flags a near match', () => {
        expect(rankTracks(BUILTINS, '1920年代', '懸疑', 5)[0]).toMatchObject({
            _id: 'footsteps',
            exact: true
        });
        expect(rankTracks(BUILTINS, '1920年代', '懸疑', 1)[0]).toMatchObject({
            _id: 'lantern',
            exact: false
        });
    });
    test('reads WebVTT and SRT, validates timestamps and preserves overlapping cues', () => {
        expect(
            parseCaptions(
                'WEBVTT\n\n00:00.500 --> 00:01.800\n<v Kei>開門\n\n00:01.000 --> 00:02.000\n<v Lin>等等',
                '玩家'
            ).map((x) => [x.start, x.speaker])
        ).toEqual([
            [500, 'Kei'],
            [1000, 'Lin']
        ]);
        expect(parseCaptions('1\n00:00:00,250 --> 00:00:01,500\n線索', 'GM')[0]).toMatchObject({
            start: 250,
            end: 1500,
            text: '線索'
        });
        expect(() => parseCaptions('1\n00:00:02,000 --> 00:00:01,000\n倒流', 'GM')).toThrow();
    });
});

describe('campaign HTTP and media worker integration', () => {
    let mongod, connection, server, db, c, url, root, g, s, base;
    const users = {
        gm: { _id: 'gm', id: 'discord-gm', userName: 'gm' },
        player: { _id: 'p', id: 'discord-p', userName: 'player' },
        outsider: { _id: 'o', id: 'discord-o', userName: 'other' }
    };
    const original = {
        CAMPAIGN_MEDIA_DIR: process.env.CAMPAIGN_MEDIA_DIR,
        CAMPAIGN_MONTHLY_MINUTES: process.env.CAMPAIGN_MONTHLY_MINUTES,
        CAMPAIGN_PILOT_IDS: process.env.CAMPAIGN_PILOT_IDS
    };
    async function request(token, route, body) {
        const headers = token ? { Authorization: 'Bearer ' + token } : {};
        if (body !== undefined) headers['content-type'] = 'application/json';
        const response = await fetch(url + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers,
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = response.headers.get('content-type')?.includes('application/json')
            ? await response.json()
            : await response.text();
        return { status: response.status, data };
    }
    beforeAll(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'hktrpg-journal-test-'));
        process.env.CAMPAIGN_MEDIA_DIR = root;
        mongod = await MongoMemoryServer.create();
        connection = await mongoose
            .createConnection(mongod.getUri(), { runtimeAdapters: { os } })
            .asPromise();
        db = connection.db;
        c = collections(db);
        const app = express();
        app.use(express.json());
        mount(app, {
            getDb: () => db,
            identify: (t) => users[t],
            cards: (id) => (id === 'discord-p' ? [{ _id: 'owned', name: '調查員' }] : [])
        });
        await new Promise((resolve) => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        url = 'http://127.0.0.1:' + server.address().port + '/campaigns/api';
    });
    beforeEach(async () => {
        const group = await request('gm', '/groups', { name: '午夜列車', system: 'CoC' });
        g = group.data.id;
        const session = await request('gm', '/groups/' + g + '/sessions', {
            title: '第一夜',
            date: '2026-12-03',
            locale: 'zh-HK'
        });
        s = session.data.id;
        base = '/groups/' + g + '/sessions/' + s;
        const invite = await request('gm', '/groups/' + g + '/invite', {});
        await request('player', '/join', { code: invite.data.code });
        process.env.CAMPAIGN_PILOT_IDS = g;
        process.env.CAMPAIGN_MONTHLY_MINUTES = '100';
    });
    afterEach(async () => {
        if (db) for (const item of Object.values(c)) await item.deleteMany({});
    });
    afterAll(async () => {
        if (server) await new Promise((resolve) => server.close(resolve));
        if (connection) await connection.close();
        if (mongod) await mongod.stop();
        if (root) await fs.rm(root, { recursive: true, force: true });
        for (const [key, value] of Object.entries(original)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    test('finds the next session in Hong Kong time, including legacy date-only sessions', async () => {
        await c.sessions.insertMany([
            { _id: 'prior-day', campaign: g, date: '2031-01-01', startTime: '23:59' },
            { _id: 'midnight', campaign: g, date: '2031-01-02', startTime: '00:00' },
            { _id: 'undated-time', campaign: g, date: '2031-01-02' },
            { _id: 'evening', campaign: g, date: '2031-01-02', startTime: '20:30' },
            { _id: 'later', campaign: g, date: '2031-01-03', startTime: '' }
        ]);
        for (const [utc, id] of [
            ['2031-01-01T16:00:30Z', 'midnight'],
            ['2031-01-01T16:01:00Z', 'evening'],
            ['2031-01-02T12:31:00Z', 'undated-time'],
            ['2031-01-02T16:00:00Z', 'later']
        ]) {
            const next = await nextSessions(c.sessions, [g], new Date(utc));
            expect(next.get(g)._id).toBe(id);
        }
    });
    test('lists the closest scheduled game for members of an active campaign', async () => {
        const route = '/groups/' + g + '/sessions';
        await expect(request('gm', route, { title: '錯誤', date: '2090-02-30' })).resolves.toMatchObject({
            status: 400
        });
        await expect(
            request('gm', route, { title: '錯誤', date: '2090-03-01', startTime: '24:00' })
        ).resolves.toMatchObject({ status: 400 });
        await c.sessions.updateOne({ _id: s }, { $set: { date: '1999-01-01' } });
        await request('gm', route, { title: '較遠', date: '2090-06-02' });
        const created = await request('gm', route, {
            title: '下一場',
            date: '2090-06-01',
            startTime: '19:30'
        });
        const groupList = await request('player', '/groups');
        expect(groupList.data[0].next).toMatchObject({
            _id: created.data.id,
            title: '下一場',
            startTime: '19:30'
        });
        expect(groupList.data[0].latest).toMatchObject({ title: '較遠' });
        const empty = await request('gm', '/groups', { name: '新團' });
        const shelf = await request('gm', '/groups');
        expect(shelf.data.find((item) => item._id === empty.data.id)).toMatchObject({
            latest: null,
            next: null,
            characters: []
        });
        expect(groupList.data).toHaveLength(1);
        await expect(request('outsider', '/groups')).resolves.toMatchObject({ data: [] });
        await c.campaigns.updateOne({ _id: g }, { $set: { status: '暫停' } });
        const paused = await request('player', '/groups');
        expect(paused.data[0].next).toBeNull();
    });
    test('keeps member RSVPs independent and requires reconfirmation after rescheduling', async () => {
        await c.sessions.updateOne({ _id: s }, { $unset: { startTime: '', scheduleRevision: '' } });
        const reply = (token, status, revision = 0) => request(token, base + '/rsvp', { status, revision });
        const schedule = { date: '2026-12-03', startTime: '', revision: 0 };
        await expect(request('player', base + '/schedule', schedule)).resolves.toMatchObject({
            status: 403
        });
        await expect(reply('outsider', 'going')).resolves.toMatchObject({ status: 404 });
        await expect(reply('player', 'invalid')).resolves.toMatchObject({ status: 400 });
        await Promise.all([reply('gm', 'going'), reply('player', 'maybe')]);
        await expect(reply('player', 'declined')).resolves.toMatchObject({
            status: 200,
            data: { myRsvp: 'declined' }
        });
        await expect(request('gm', base + '/schedule', schedule)).resolves.toMatchObject({ status: 204 });
        const original = await request('player', base);
        expect(original.data.rsvps).toEqual(
            expect.arrayContaining([
                { name: 'gm', status: 'going' },
                { name: 'player', status: 'declined' }
            ])
        );
        expect(original.data.rsvps).toHaveLength(2);
        await expect(reply('player', '')).resolves.toMatchObject({
            data: { myRsvp: '', rsvps: [{ name: 'gm', status: 'going' }] }
        });
        await request('player', base + '/note', { text: '保留這段筆記' });
        await request('gm', base + '/recap', { draft: '公開的團錄', publish: true, public: true });
        await c.campaigns.updateOne({ _id: g }, { $set: { public: true } });
        const shared = await request(null, '/public/' + g);
        expect(shared.data.sessions[0]).toEqual({
            date: schedule.date,
            title: '第一夜',
            recap: '公開的團錄'
        });
        const changes = await Promise.all(
            ['20:00', '21:00'].map((startTime) =>
                request('gm', base + '/schedule', { ...schedule, startTime })
            )
        );
        expect(changes.map((r) => r.status).sort()).toEqual([204, 409]);
        await expect(reply('player', 'going')).resolves.toMatchObject({ status: 409 });
        await expect(request('player', base)).resolves.toMatchObject({
            data: { scheduleRevision: 1, myRsvp: '', rsvps: [], note: '保留這段筆記' }
        });
        await expect(reply('player', 'going', 1)).resolves.toMatchObject({ data: { myRsvp: 'going' } });
    });
    test('uses membership and ownership for private notes, linked cards, and public selections', async () => {
        await expect(request(null, base)).resolves.toMatchObject({ status: 401 });
        await expect(request('outsider', base)).resolves.toMatchObject({ status: 404 });
        await expect(
            request('player', base + '/recap', { draft: 'spoiler', publish: true })
        ).resolves.toMatchObject({ status: 403 });
        await expect(
            request('player', '/groups/' + g + '/characters', { card: 'foreign', name: 'X' })
        ).resolves.toMatchObject({ status: 403 });
        const char = await request('player', '/groups/' + g + '/characters', {
            card: 'owned',
            bio: '探員',
            canPublish: true
        });
        expect(char.status).toBe(201);
        await request('gm', '/groups/' + g + '/characters/' + char.data.id + '/share', { shared: true });
        await request('player', base + '/note', { text: '個人秘密' });
        await expect(request('gm', base)).resolves.toMatchObject({ data: { note: '' } });
        await request('gm', base + '/recap', { draft: '已找回車票', publish: true, public: true });
        await request('gm', base + '/recap', { draft: '未揭露結局' });
        await request('gm', '/groups/' + g + '/settings', {
            name: '午夜列車',
            system: 'CoC',
            status: '進行中',
            public: true
        });
        const shared = await request(null, '/public/' + g);
        expect(shared.data.characters).toEqual([{ name: '調查員', bio: '探員' }]);
        expect(shared.data.sessions).toEqual([
            { title: '第一夜', date: '2026-12-03', recap: '已找回車票' }
        ]);
        expect(JSON.stringify(shared.data)).not.toContain('秘密');
        await request('gm', base + '/recap', { unshare: true });
        await expect(request('gm', base)).resolves.toMatchObject({
            data: { draft: '未揭露結局', published: '已找回車票', publicRecap: false }
        });
        await expect(request(null, '/public/' + g)).resolves.toMatchObject({ data: { sessions: [] } });
    });
    test('imports subtitles with no speech charge, corrects a cue, generates a draft', async () => {
        const upload = await fetch(url + base + '/import?name=Lin.srt', {
            method: 'POST',
            headers: { Authorization: 'Bearer gm', 'Content-Type': 'application/octet-stream' },
            body: '1\n00:00:01,500 --> 00:00:02,500\n我執起張車票。'
        });
        expect(upload.status).toBe(201);
        const { data: cues } = await request('gm', base + '/cues');
        expect(cues[0]).toMatchObject({ speaker: 'Lin', start: 1500 });
        await expect(
            request('gm', base + '/cues/' + cues[0]._id, { speaker: '林', text: '我拾起車票。' })
        ).resolves.toMatchObject({ status: 204 });
        await expect(request('gm', base + '/generate', {})).resolves.toMatchObject({ status: 202 });
        await workOnce(c, { summarize: async (lines) => lines[0].speaker + '拾起車票。' });
        await expect(request('gm', base)).resolves.toMatchObject({ data: { draft: '林拾起車票。' } });
        expect(await c.budget.countDocuments()).toBe(0);
    });
    const browserTest = process.env.JOURNAL_TEST_CHROME ? test : test.skip;
    browserTest(
        'saves edits privately and drops stale dialogs and music actions on navigation',
        async () => {
            const other = await request('gm', '/groups/' + g + '/sessions', {
                title: '第二夜',
                date: '2030-10-10'
            });
            const site = url.slice(0, -'/api'.length);
            const secondHash = '#/g/' + g + '/s/' + other.data.id;
            await c.campaigns.updateOne({ _id: g }, { $set: { public: true } });
            await c.live.insertOne({
                _id: 'test-voice',
                session: s,
                commands: [],
                expires: new Date(Date.now() + WEEK)
            });
            const browser = await require('puppeteer-core').launch({
                executablePath: process.env.JOURNAL_TEST_CHROME
            });
            try {
                const tab = await browser.newPage();
                const errors = [];
                tab.on('pageerror', (error) => errors.push(error.message));
                await tab.evaluateOnNewDocument(() => sessionStorage.setItem('journal-token', 'gm'));
                const first = site + '#/g/' + g + '/s/' + s;
                await tab.goto(first);
                const edit = () => tab.locator('[data-act=edit-recap]').click();
                const save = async () => {
                    const response = tab.waitForResponse(
                        (r) => r.url().endsWith('/recap') && r.status() === 204
                    );
                    await tab.click('#editor button[type=submit]');
                    await response;
                    await tab.waitForFunction(
                        () =>
                            !document.querySelector('dialog').open && !document.querySelector('#app').inert
                    );
                };
                await edit();
                await tab.type('[name=draft]', '已公布的回顧');
                await tab.select('[name=audience]', 'public');
                await save();
                await edit();
                expect(await tab.$eval('[name=audience]', (el) => el.value)).toBe('draft');
                await tab.type('[name=draft]', '未揭露的線索');
                await save();
                const visitor = await browser.newPage();
                await visitor.goto(site + '/share/' + g);
                await visitor.waitForSelector('.public-recap');
                expect(await visitor.$eval('.public-recap .prose', (el) => el.textContent)).toBe(
                    '已公布的回顧'
                );
                await expect(request('player', base)).resolves.toMatchObject({
                    data: { published: '已公布的回顧' }
                });

                await tab.click('[data-pane=notes]');
                await tab.click('[data-act=note]');
                await tab.type('[name=text]', '第一夜的草稿');
                await tab.evaluate((hash) => {
                    location.hash = hash;
                }, secondHash);
                await tab.waitForFunction(() => document.querySelector('h1')?.textContent === '第二夜');
                expect(await tab.$eval('dialog', (el) => el.open)).toBe(false);
                await expect(
                    request('gm', '/groups/' + g + '/sessions/' + other.data.id)
                ).resolves.toMatchObject({ data: { note: '' } });

                await tab.goto(first + '/music');
                await tab.waitForSelector('[data-act=scene-play]', { visible: true });
                // Hold the result of the first session's track search until the second session is on screen.
                const playerRequests = [];
                tab.on('request', (req) => {
                    if (req.url().endsWith('/player')) playerRequests.push(req.url());
                });
                await tab.evaluate(() => {
                    const fetch = globalThis.fetch.bind(globalThis);
                    globalThis.fetch = async (...args) => {
                        const response = await fetch(...args);
                        if (String(args[0]).includes('/music?')) {
                            await new Promise((resolve) => {
                                globalThis.releaseMusic = resolve;
                            });
                        }
                        return response;
                    };
                });
                await tab.click('[data-act=scene-play]');
                await tab.waitForFunction(() => typeof globalThis.releaseMusic === 'function');
                await tab.evaluate((hash) => {
                    location.hash = hash;
                }, secondHash);
                await tab.waitForFunction(() => document.querySelector('h1')?.textContent === '第二夜');
                await tab.evaluate(() => globalThis.releaseMusic());
                await tab.waitForNetworkIdle();
                expect(playerRequests).toEqual([]);
                expect(errors).toEqual([]);
            } finally {
                await browser.close();
            }
        }
    );
    test('keeps a GM edit made while generating a new suggestion after an earlier failure', async () => {
        await c.sessions.updateOne(
            { _id: s },
            { $set: { recapError: '上次失敗', autoRecapAt: new Date() } }
        );
        await workOnce(c, {
            summarize: async () => {
                await request('gm', base + '/recap', { draft: 'GM 校訂中的版本' });
                return '$模型建議';
            }
        });
        const session = await c.sessions.findOne({ _id: s });
        expect(session).toMatchObject({
            draft: 'GM 校訂中的版本',
            suggested: '$模型建議',
            recapState: 'done'
        });
        expect(session).not.toHaveProperty('recapError');
    });
    test('requires a dedicated recap key when changing providers', async () => {
        await expect(
            summarize([], {
                OPENAI_SECRET_1: 'test',
                CAMPAIGN_RECAP_MODEL: 'test-model',
                OPENAI_BASEPATH: 'https://shared.example/v1',
                CAMPAIGN_RECAP_BASE_URL: 'https://recaps.example/v1'
            })
        ).rejects.toMatchObject({ status: 503 });
        await expect(
            summarize([], {
                OPENAI_SECRET_1: 'test',
                CAMPAIGN_RECAP_MODEL: 'test-model',
                OPENAI_BASEPATH: 'https://shared.example/v1',
                CAMPAIGN_RECAP_BASE_URL: 'https://shared.example/recaps'
            })
        ).rejects.toMatchObject({ status: 409 });
    });
    test('handles a Craig-style archive, audio conversion, resumable work and seven-day expiry', async () => {
        const bytes = await fs.readFile(path.join(__dirname, 'fixtures/campaign/craig.zip'));
        expect(
            await importUpload(c, { _id: s, campaign: g }, 'Craig.zip', '', Readable.from([bytes]))
        ).toEqual({ count: 2, hasCaptions: true });
        await workOnce(c);
        const m = await c.media.findOne({ state: 'ready' });
        expect(m.duration).toBeGreaterThan(400);
        await Promise.all([queueTranscription(c, g, s, [m._id]), queueTranscription(c, g, s, [m._id])]);
        await expect(c.budget.findOne()).resolves.toMatchObject({ used: m.duration });
        const fn = jest.fn(async () => [{ start: 100, end: 400, text: '測試語音' }]);
        const adapters = { transcribe: fn, summarize: async () => '第一夜的回顧' };
        await workOnce(c, adapters);
        await workOnce(c, adapters);
        const completed = await c.sessions.findOne({ _id: s });
        expect(completed.draft).toBe('第一夜的回顧');
        expect(fn).toHaveBeenCalledTimes(1);
        await expect(request('outsider', '/media/' + m._id + '/audio')).resolves.toMatchObject({
            status: 404
        });
        const playback = await fetch(url + '/media/' + m._id + '/audio', {
            headers: { Authorization: 'Bearer player', Range: 'bytes=0-3' }
        });
        expect(playback.status).toBe(206);
        expect(await playback.text()).toBe('fLaC');
        await prune(c, new Date(Date.now() + WEEK + 1000));
        await expect(request('player', '/media/' + m._id + '/audio')).resolves.toMatchObject({
            status: 404
        });
        expect(await c.cues.countDocuments({ session: s })).toBe(2);
        await expect(fs.stat(location(m._id, '.source'))).rejects.toMatchObject({ code: 'ENOENT' });
    });
    test('keeps leased and renewed recordings through pruning and finishes interrupted cleanup', async () => {
        const now = new Date(),
            old = new Date(+now - 2 * WEEK),
            future = new Date(+now + WEEK);
        const active = randomUUID(),
            renewed = randomUUID(),
            staged = randomUUID();
        const finished = randomUUID();
        await c.media.insertMany([
            { _id: active, state: 'working', expires: old, lease: future },
            { _id: renewed, state: 'ready', expires: old },
            { _id: staged, state: 'discarding', afterImport: 'caption', expires: old },
            { _id: finished, state: 'purging', expires: old }
        ]);
        await c.cues.insertMany([
            { _id: randomUUID(), media: staged, session: s, text: '未完成的匯入' },
            { _id: randomUUID(), media: finished, session: s, text: '已完成的字幕' }
        ]);
        const transcript = await request('gm', base + '/cues');
        expect(transcript.data.map((cue) => cue.text)).toEqual(['已完成的字幕']);
        await fs.mkdir(path.dirname(location(active, '.flac')), { recursive: true });
        for (const id of [active, renewed]) {
            const file = location(id, '.flac');
            await fs.writeFile(file, 'test audio');
            await fs.utimes(file, old, old);
        }
        const update = c.media.updateOne.bind(c.media);
        const hook = jest.spyOn(c.media, 'updateOne').mockImplementation(async (filter, ...args) => {
            if (filter._id === renewed) {
                await update({ _id: renewed }, { $set: { expires: future } });
            }
            return update(filter, ...args);
        });
        try {
            await prune(c, now);
        } finally {
            hook.mockRestore();
        }
        await expect(c.media.findOne({ _id: active })).resolves.toMatchObject({ state: 'working' });
        await expect(c.media.findOne({ _id: renewed })).resolves.toMatchObject({
            state: 'ready',
            expires: future
        });
        for (const id of [active, renewed]) {
            await expect(fs.readFile(location(id, '.flac'), 'utf8')).resolves.toBe('test audio');
        }
        expect(await c.media.countDocuments({ _id: staged })).toBe(0);
        expect(await c.cues.countDocuments({ media: staged })).toBe(0);
        await prune(c, new Date(+future + 1));
        expect(await c.media.countDocuments({ state: 'expired' })).toBe(3);
        for (const id of [active, renewed]) {
            await expect(fs.stat(location(id, '.flac'))).rejects.toMatchObject({ code: 'ENOENT' });
        }
    });
    test('preserves the shared budget under concurrent submissions and blocks unlisted campaigns', async () => {
        const ids = [randomUUID(), randomUUID()];
        await c.media.insertMany(
            ids.map((_id) => ({
                _id,
                campaign: g,
                session: s,
                state: 'ready',
                duration: 45_000,
                expires: new Date(Date.now() + WEEK)
            }))
        );
        process.env.CAMPAIGN_MONTHLY_MINUTES = '1';
        const results = await Promise.all(
            ids.map((id) => request('gm', base + '/transcribe', { ids: [id] }))
        );
        expect(results.map((r) => r.status).sort()).toEqual([202, 429]);
        process.env.CAMPAIGN_PILOT_IDS = '';
        await expect(request('gm', base + '/transcribe', { ids })).resolves.toMatchObject({ status: 403 });
    });
    test('keeps an uncertain paid request pending and never resubmits it on a worker restart', async () => {
        const audio = Readable.from([
            await fs.readFile(path.join(__dirname, '../assets/campaign-music/hearth.ogg'))
        ]);
        await importUpload(c, { _id: s, campaign: g }, 'sample.ogg', '玩家', audio);
        await workOnce(c);
        const media = await c.media.findOne({ session: s });
        await queueTranscription(c, g, s, [media._id]);
        const transcribe = jest.fn(async () => {
            throw new Error('Connection interrupted');
        });
        await workOnce(c, { transcribe });
        expect(await workOnce(c, { transcribe })).toBe(false);
        await expect(request('gm', base + '/retry/' + media._id, {})).resolves.toMatchObject({
            status: 409
        });
        expect(transcribe).toHaveBeenCalledTimes(1);
        await expect(c.media.findOne({ _id: media._id })).resolves.toMatchObject({
            state: 'failed',
            pending: 0
        });
    });
    test('sends the selected locale and audio in the Azure multipart request and reads phrase offsets', async () => {
        const file = location(randomUUID(), '.flac');
        await fs.writeFile(file, 'sample');
        const mock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
            ok: true,
            json: async () => ({
                phrases: [{ offsetMilliseconds: 110, durationMilliseconds: 280, text: '車票' }]
            })
        });
        try {
            expect(
                await azure(file, 'zh-HK', {
                    CAMPAIGN_AZURE_RESOURCE: 'local-test',
                    CAMPAIGN_AZURE_KEY: 'test-only'
                })
            ).toEqual([{ start: 110, end: 390, text: '車票' }]);
            const [endpoint, options] = mock.mock.calls[0];
            expect(endpoint).toContain(
                'local-test.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe'
            );
            expect(JSON.parse(options.body.get('definition'))).toEqual({ locales: ['zh-HK'] });
            expect(options.body.get('audio').size).toBe(6);
        } finally {
            mock.mockRestore();
        }
    });
    test('routes player controls only to a GM-owned active session and valid tracks', async () => {
        const original = await fs.readFile(path.join(__dirname, '../assets/campaign-music/hearth.ogg'));
        const meta = new URLSearchParams({
            name: 'campfire.ogg',
            title: '試團曲',
            era: '現代',
            mood: '平靜',
            tension: '1'
        });
        const upload = await fetch(url + '/groups/' + g + '/music?' + meta, {
            method: 'POST',
            headers: {
                Authorization: 'Bearer gm',
                'Content-Type': 'application/octet-stream'
            },
            body: original
        });
        expect(upload.status).toBe(201);
        const { id: track } = await upload.json();
        const songs = await request('player', '/groups/' + g + '/music?' + meta);
        expect(songs.data[0]).toMatchObject({ _id: track, exact: true, title: '試團曲' });
        await expect(
            request('gm', base + '/player', { action: 'play', track: 'lantern' })
        ).resolves.toMatchObject({ status: 409 });
        await c.live.insertOne({
            _id: 'guild',
            session: s,
            expires: new Date(Date.now() + 60_000),
            commands: []
        });
        await expect(
            request('player', base + '/player', { action: 'play', track: 'lantern' })
        ).resolves.toMatchObject({ status: 403 });
        await expect(
            request('gm', base + '/player', { action: 'play', track: 'another-campaign-file' })
        ).resolves.toMatchObject({ status: 404 });
        await expect(
            request('gm', base + '/player', { action: 'play', track: 'lantern' })
        ).resolves.toMatchObject({ status: 202 });
        await expect(c.live.findOne()).resolves.toMatchObject({
            commands: [{ action: 'play', track: 'lantern' }]
        });
    });
    test('binds once, captures two opted-in Opus streams during music, withdraws and handles a disconnect', async () => {
        const controller = runtime(() => db);
        const streams = new Map();
        const connection = new EventEmitter();
        connection.state = { status: 'ready' };
        connection.receiver = {
            subscribe: jest.fn((id) => {
                const stream = new PassThrough({ objectMode: true });
                streams.set(id, stream);
                return stream;
            })
        };
        connection.subscribe = jest.fn();
        connection.destroy = jest.fn(() => {
            connection.state.status = 'destroyed';
        });
        voice.joinVoiceChannel.mockReturnValue(connection);
        const channel = { id: 'table', type: 2, send: jest.fn(async () => {}) };
        const pair = await request('gm', base + '/pair', {});
        const interact = async (id, action) => {
            const i = {
                guildId: 'guild',
                guild: { voiceAdapterCreator: {} },
                user: { id },
                inGuild: () => true,
                member: {
                    id,
                    user: { id, bot: false },
                    displayName: id,
                    voice: { channel, channelId: channel.id }
                },
                options: { getString: () => pair.data.code, getSubcommand: () => action },
                deferReply: jest.fn(),
                editReply: jest.fn()
            };
            await controller.handle(i);
            return i.editReply.mock.calls[0][0];
        };
        const opus = new Opus(16_000, 1, Opus.Application.AUDIO);
        try {
            await interact('keeper', 'bind');
            expect(connection.subscribe).toHaveBeenCalledTimes(1);
            await expect(c.sessions.findOne({ _id: s })).resolves.not.toHaveProperty('pair');
            await interact('keeper', 'record');
            expect(streams.size).toBe(0);
            await interact('first', 'consent');
            const encoded = Buffer.from(opus.encode(Buffer.alloc(640, 5), 320));
            streams.get('first').write(encoded);
            await interact('late', 'consent');
            streams.get('late').write(encoded);
            await request('gm', base + '/player', { action: 'play', track: 'footsteps' });
            const deadline = Date.now() + 5000;
            let live = await c.live.findOne({ _id: 'guild' });
            while (!live.playing && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 100));
                live = await c.live.findOne({ _id: 'guild' });
            }
            expect(live.playing).toBe('footsteps');
            expect(connection.receiver.subscribe.mock.calls.map((x) => x[0])).toEqual(['first', 'late']);
            await interact('first', 'withdraw');
            const oldStream = streams.get('first');
            expect(oldStream.destroyed).toBe(true);
            await interact('first', 'consent');
            oldStream.emit('error', new Error('old stream closed'));
            expect(streams.get('first').destroyed).toBe(false);
            streams.get('first').write(encoded);
            streams.get('late').write(encoded);
            connection.emit(voice.VoiceConnectionStatus.Disconnected);
            await controller.shutdown();
            expect(await c.live.countDocuments()).toBe(0);
            const files = await c.media.find({ session: s }).toArray();
            expect(files.map((x) => x.speaker).sort()).toEqual(['first', 'first', 'late']);
            for (const file of files) {
                const bytes = await fs.readFile(location(file._id, '.source'));
                expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
            }
        } finally {
            opus.delete();
            await controller.shutdown();
        }
    });
});
