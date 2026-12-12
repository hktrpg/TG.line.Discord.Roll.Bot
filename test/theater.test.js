'use strict';
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

test('editing history, cue parsing and portable 3D scene files', () => {
    execFileSync(process.execPath, [require.resolve('./fixtures/theater-editing.mjs')]);
});
const express = require('express');
const mongoose = require('mongoose');
const sharp = require('sharp');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { mountTheater, roll } = require('../modules/theater/routes');
const { bindChannel, dispatch, sendImage, collections } = require('../modules/theater/delivery');

let mongo, connection, db, server, base, shot;
const original = process.env.THEATER_CHANNELS_ENABLED;
beforeAll(async () => {
    process.env.THEATER_CHANNELS_ENABLED = 'true';
    mongo = await MongoMemoryServer.create();
    connection = await mongoose
        .createConnection(mongo.getUri(), { runtimeAdapters: { os: require('node:os') } })
        .asPromise();
    db = connection.db;
    shot = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#813457' } })
        .jpeg()
        .toBuffer();
}, 60_000);
afterAll(async () => {
    if (original === undefined) delete process.env.THEATER_CHANNELS_ENABLED;
    else process.env.THEATER_CHANNELS_ENABLED = original;
    await connection?.close();
    await mongo?.stop();
});
// Each case exercises the real per-router limits without consuming another case's quota.
beforeEach(async () => {
    const app = express();
    mountTheater(app, () => db);
    await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', resolve);
    });
    base = 'http://127.0.0.1:' + server.address().port + '/api/theater/';
});
afterEach(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
});
function post(path, owner, body) {
    return fetch(base + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + owner, 'Content-Type': 'image/jpeg' },
        body,
    });
}
function read(path, owner) {
    return fetch(base + path, { headers: { Authorization: 'Bearer ' + owner } });
}
async function status(promise) {
    const res = await promise;
    return res.status;
}
async function json(promise) {
    const res = await promise;
    return res.json();
}
async function open() {
    const res = await post('rooms');
    expect(res.status).toBe(201);
    const room = await res.json();
    return { room: 'rooms/' + room.id, key: room.key, id: room.id };
}
const admin = { botname: 'Telegram', groupid: '-10017', userrole: 3 };
async function bind(room, key, channel = admin) {
    const response = await post(room + '/pair', key);
    const { pair } = await response.json();
    expect(await bindChannel({ ...channel, code: pair }, db)).toContain('已允許');
    const targets = await read(room + '/targets', key);
    const [t] = await targets.json();
    return t.key;
}
test('publishing requires the GM capability and expected revision; player sees only recent frames', async () => {
    const { room, key, id } = await open();
    expect(await status(post(room + '/publish?revision=0', id, shot))).toBe(403);
    expect(await status(post(room + '/publish?revision=0', key, Buffer.from('bad')))).toBe(422);
    const frames = [];
    for (let i = 0; i < 13; i++) {
        const r = await post(room + '/publish?name=room&revision=' + i, key, shot);
        expect(r.status).toBe(200);
        const frame = await r.json();
        frames.push(frame.id);
    }
    expect(await status(post(room + '/publish?revision=1', key, shot))).toBe(409);
    const data = await json(read(room));
    expect(data.frames).toHaveLength(12);
    expect(data.frames[0]).toEqual({
        id: frames[1],
        name: 'room',
        particle: 'none',
        transition: 'fade',
        seconds: 6,
    });
    expect(await status(read(room + '/frames/' + frames[0]))).toBe(404);
    const response = await read(room + '/frames/' + frames[1]);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(await status(post(room + '/close', key))).toBe(200);
    expect(await status(read(room))).toBe(404);
});
test('single-use pairing rejects ordinary members, expired codes and a second redemption', async () => {
    const { room, id, key } = await open();
    const { pair: code } = await json(post(room + '/pair', key));
    const params = { ...admin, code };
    expect(await bindChannel({ ...params, userrole: 1 }, db)).toContain('權限');
    expect(
        await bindChannel(
            { ...params, botname: 'Line', groupid: 'C' + 'a'.repeat(32), userid: 'not-listed' },
            db,
        ),
    ).toContain('權限');
    expect(await bindChannel(params, db)).toContain('已允許');
    expect(await bindChannel(params, db)).toContain('已使用');
    const next = await json(post(room + '/pair', key));
    await collections(db).rooms.updateOne({ _id: id }, { $set: { pairExpires: new Date(0) } });
    expect(await bindChannel({ ...params, code: next.pair }, db)).toContain('過期');
    expect(await status(read(room + '/targets'))).toBe(403);
});
test('delivery is scoped to a room, idempotent and claimed by one gateway', async () => {
    const { room, key } = await open(),
        other = await open(),
        target = await bind(room, key);
    const id = randomUUID(),
        path = '/send/' + target + '/' + id;
    expect(await status(post(other.room + path, other.key, shot))).toBe(403);
    for (let i = 0; i < 2; i++) expect(await status(post(room + path, key, shot))).toBe(202);
    const send = jest.fn();
    await Promise.all([dispatch(db, 'Telegram', send), dispatch(db, 'Telegram', send)]);
    expect(send).toHaveBeenCalledTimes(1);
    const res = await read(room + '/status/' + id, key);
    expect(await res.json()).toMatchObject({ state: 'sent' });
});
test('revocation discards pending jobs; unknown responses never auto-send again', async () => {
    const { room, key } = await open(),
        target = await bind(room, key);
    const ids = [randomUUID(), randomUUID()];
    const send = jest.fn().mockRejectedValue(new Error('response lost'));
    for (const id of ids) await post(room + '/send/' + target + '/' + id, key, shot);
    await dispatch(db, 'Telegram', send);
    await bindChannel({ ...admin, code: 'off' }, db);
    await dispatch(db, 'Telegram', send);
    await dispatch(db, 'Telegram', send);
    expect(send).toHaveBeenCalledTimes(1);
    const states = await Promise.all(
        ids.map(async (id) => {
            const r = await read(room + '/status/' + id, key);
            const x = await r.json();
            return x.state;
        }),
    );
    expect(states.sort()).toEqual(['failed', 'unknown']);
});
test('expired rooms deny reads and writes even before the TTL index runs', async () => {
    const { room, key, id } = await open();
    await collections(db).rooms.updateOne({ _id: id }, { $set: { expires: new Date(0) } });
    expect(await status(read(room))).toBe(404);
    expect(await status(post(room + '/pair', key))).toBe(403);
});
test.each([
    ['Telegram', 'photo'],
    ['Discord', 'files[0]'],
])('%s builds an image attachment and requires a receipt', async (platform, field) => {
    const req = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ id: '1', result: { message_id: 22 } })));
    await sendImage({ platform, channel: '123' }, { image: shot.toString('base64') }, req);
    const form = req.mock.calls[0][1].body;
    expect(form.get(field).size).toBe(shot.length);
    if (platform === 'Telegram') expect(form.get('chat_id')).toBe('123');
});
test('LINE stores a temporary immutable image retrievable at the link in its push payload', async () => {
    const old = { ...process.env };
    process.env.THEATER_LINE_OPERATORS = 'line-op';
    process.env.THEATER_PUBLIC_ORIGIN = 'https://example.com';
    try {
        const { room, key } = await open();
        const target = await bind(room, key, {
            botname: 'Line',
            userid: 'line-op',
            groupid: 'C' + 'a'.repeat(32),
        });
        const res = await post(room + '/send/' + target + '/' + randomUUID(), key, shot);
        expect(res.status).toBe(202);
        const req = jest.fn().mockResolvedValue(new Response('{}'));
        await dispatch(db, 'Line', (t, j) => sendImage(t, j, req));
        const [m] = JSON.parse(req.mock.calls[0][1].body).messages;
        const media = m.originalContentUrl.split('/').pop();
        expect(m.previewImageUrl).toBe('https://example.com/api/theater/image/' + media);
        expect(await status(read('image/' + media))).toBe(200);
        await collections(db).jobs.updateOne({ media }, { $set: { expires: new Date(0) } });
        expect(await status(read('image/' + media))).toBe(404);
    } finally {
        for (const key of ['THEATER_PUBLIC_ORIGIN', 'THEATER_LINE_OPERATORS']) {
            if (old[key] === undefined) delete process.env[key];
            else process.env[key] = old[key];
        }
    }
});
test('each D2 through D100 has every numbered face, ten materials and valid random results', async () => {
    for (let n = 2; n <= 100; n++) {
        const x = await roll({ engine: 'physical', sides: n, count: 20 });
        expect(x.dice).toHaveLength(20);
        expect(
            x.dice.every((d) => d.sides === n && Number.isInteger(d.value) && d.value >= 1 && d.value <= n),
        ).toBe(true);
    }
    await expect(roll({ engine: 'physical', sides: 101, count: 1 })).rejects.toThrow();
    execFileSync(process.execPath, [
        '--input-type=module',
        '-e',
        `
        import assert from 'node:assert/strict';
        import {geometry,materials} from './views/scripts/theater/dice.mjs';
        import {valid,example} from './views/scripts/theater/scene.mjs';
        assert.equal(new Set(materials.map(m=>m[2])).size,10);
        for(let n=2;n<=100;n++){
            const faces=geometry(n).filter(f=>f.value);
            assert.deepEqual(faces.map(f=>f.value),Array.from({length:n},(_,i)=>i+1));
            assert(faces.every(f=>f.poly.length>=3&&f.poly.flat().every(Number.isFinite)));
        }
        const p=example();assert(valid(p));p.scenes[0].layers[0].asset='bad';assert(!valid(p));
    `,
    ]);
});
test('BCDice reports the actual dice, including the secret flag', async () => {
    const result = await roll({ engine: 'bc', system: 'Cthulhu7th:ChineseTraditional', command: 'S2D6' });
    expect(result.secret).toBe(true);
    expect(result.dice).toHaveLength(2);
    expect(result.dice.every((d) => d.sides === 6 && d.value >= 1 && d.value <= 6)).toBe(true);
});

test('Telegram forum topics are separate destinations', async () => {
    const { room, key } = await open();
    const target = await bind(room, key, { ...admin, channelid: 42 });
    await bindChannel({ ...admin, code: 'off' }, db);
    const req = jest.fn().mockResolvedValue(new Response(JSON.stringify({ result: { message_id: 4 } })));
    expect(await status(post(room + '/send/' + target + '/' + randomUUID(), key, shot))).toBe(202);
    await dispatch(db, 'Telegram', (a, b) => sendImage(a, b, req));
    expect(req.mock.calls[0][1].body.get('message_thread_id')).toBe('42');
});

function accountRequest(path, token, body) {
    return fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
    });
}
async function createCardUser(name, channel = []) {
    const security = require('../utils/security');
    const password = randomUUID();
    const { insertedId } = await db.collection('accountpws').insertOne({
        userName: name,
        password: await security.hashPassword(password),
        channel,
    });
    return {
        password,
        token: security.generateToken({ id: String(insertedId), userName: name }),
    };
}
test('card sign-in, scoped history, bounded project slots and concurrent edits', async () => {
    const user = await createCardUser('stage-owner');
    const other = await createCardUser('stage-visitor');
    const login = (userPassword) => accountRequest('login', '', { userName: 'Stage-Owner', userPassword });
    expect(await status(login('wrong-password'))).toBe(401);
    const { token } = await json(login(user.password));
    expect(require('../utils/security').validateJWTAuth({ token, userName: 'stage-owner' }).valid).toBe(true);
    expect(await status(read('account', ''))).toBe(401);
    const record = { kind: 'roll', text: '1D6 → 3' };
    expect(await status(accountRequest('account/history', token, { ...record, secret: true }))).toBe(400);
    expect(await status(accountRequest('account/history', token, record))).toBe(200);
    const project = { version: 1, name: 'Stage', scenes: [{ name: 'Intro' }] };
    const path = 'account/projects/1';
    const save = (version) => accountRequest(path + '?version=' + version, token, project);
    expect(await status(save(0))).toBe(200);
    expect(await status(save(0))).toBe(409);
    const results = await Promise.all([status(save(1)), status(save(1))]);
    expect(results.sort()).toEqual([200, 409]);
    expect(await json(read(path, user.token))).toEqual(project);
    expect(await status(read(path, other.token))).toBe(404);
    expect(await status(accountRequest('account/projects/6?version=0', token, project))).toBe(400);
    expect(await json(read('account', other.token))).toMatchObject({ projects: [], history: [] });
    const profile = await json(read('account', user.token));
    expect(profile.history).toMatchObject([record]);
    expect(profile.projects).toMatchObject([{ name: 'Stage', version: 2 }]);
    expect(profile).not.toHaveProperty('password');
}, 20_000);

test('roll history keeps only public faces and appearance, alongside legacy text entries', async () => {
    const { token } = await createCardUser('stage-history');
    const roll = {
        dice: [{ sides: 20, value: 17 }],
        style: 3,
        display: 'physical',
        showBackground: false,
        showTitle: false,
        showText: false,
    };
    const entry = { kind: 'roll', text: '1D20 → 17', roll };
    const record = (fields) => status(accountRequest('account/history', token, { ...entry, ...fields }));
    expect(await record({ kind: 'publish' })).toBe(400);
    for (const invalid of [
        { secret: true },
        { dice: Array.from({ length: 21 }, () => roll.dice[0]) },
        { dice: [{ sides: 6, value: 7 }] },
        { dice: [null] },
        { style: 10 },
        { showTitle: 1 },
    ]) {
        expect(await record({ roll: { ...roll, ...invalid } })).toBe(400);
    }
    expect(
        await record({ roll: { ...roll, command: 'unused', dice: [{ ...roll.dice[0], extra: 'ignored' }] } }),
    ).toBe(200);
    const { history } = await json(read('account', token));
    expect(history).toEqual([{ ...entry, date: expect.any(String) }]);
});

test('card delivery requires a matching registration and consent at enqueue and dispatch', async () => {
    const channel = {
        _id: new mongoose.Types.ObjectId(),
        id: '123456',
        botname: 'Discord',
        titleName: 'Stage',
    };
    const user = await createCardUser('stage-gm', [channel]);
    const { room, key } = await open();
    const target = 'card-' + channel._id;
    const send = (token) =>
        fetch(base + room + '/send/' + target + '/' + randomUUID(), {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + key, 'X-Card-Token': token, 'Content-Type': 'image/jpeg' },
            body: shot,
        });
    expect(await status(send(user.token))).toBe(403);
    const allow = { id: channel.id, botname: channel.botname };
    await db.collection('allowrollings').insertOne({ ...allow });
    expect(await status(send(''))).toBe(401);
    const other = await createCardUser('stage-guest');
    expect(await status(send(other.token))).toBe(403);
    const profile = await json(read('account', user.token));
    expect(profile.targets).toMatchObject([{ key: target, platform: 'Discord' }]);
    expect(await status(send(user.token))).toBe(202);
    const deliver = jest.fn();
    await db.collection('allowrollings').deleteOne(allow);
    await dispatch(db, 'Discord', deliver);
    expect(deliver).not.toHaveBeenCalled();
    await db.collection('allowrollings').insertOne({ ...allow });
    expect(await status(send(user.token))).toBe(202);
    await dispatch(db, 'Discord', deliver);
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ channel: channel.id }), expect.anything());
    expect(await status(send(user.token))).toBe(202);
    await db.collection('accountpws').updateOne({ userName: 'stage-gm' }, { $set: { channel: [] } });
    await dispatch(db, 'Discord', deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
}, 15_000);

test('all studio aspect ratios publish at native dimensions and unknown sizes are rejected', async () => {
    const { room, key } = await open();
    let revision = 0;
    for (const [width, height] of Object.values(require('../views/scripts/theater/formats.json'))) {
        const image = await sharp(shot).resize(width, height).jpeg().toBuffer();
        const response = await post(room + '/publish?revision=' + revision, key, image);
        expect(response.status).toBe(200);
        const frame = await response.json();
        revision = frame.revision;
        const picture = await read(room + '/frames/' + frame.id);
        const info = await sharp(Buffer.from(await picture.arrayBuffer())).metadata();
        expect([info.width, info.height]).toEqual([width, height]);
    }
    const wrong = await sharp(shot).resize(512, 512).jpeg().toBuffer();
    expect(await status(post(room + '/publish?revision=' + revision, key, wrong))).toBe(422);
});
test('physical dice can also be rolled privately', async () => {
    expect(await roll({ engine: 'physical', sides: 20, count: 1, secret: true })).toMatchObject({
        secret: true,
    });
});

test('theater serves only the PDF renderer and its resources, with local media playback', async () => {
    const page = await fetch(new URL('/theater', base));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("media-src 'self' blob:");
    for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
        const response = await fetch(new URL('/theater-pdf/' + file, base), { method: 'HEAD' });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('javascript');
    }
    const metadata = await fetch(new URL('/theater-pdf/package.json', base));
    expect(metadata.status).toBe(404);
});
