'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { loadFeatures } = require('../www/features');
const { createApp } = require('../www/app');
const { attachSockets } = require('../www/sockets');

jest.mock('../modules/db/schema', () => ({}));
jest.mock('../modules/www/character-action-router', () => ({ resolveCharacterAction: jest.fn(), replayCharacterAction: jest.fn() }));
jest.mock('../modules/analytics', () => ({}));
jest.mock('../modules/patreon/patreon-sync', () => ({}));
jest.mock('../modules/db/records', () => ({ on: jest.fn(), chatRoomGetMax: () => 10 }));
jest.mock('../modules/roll-worker/defer-queue', () => ({
    registerDeliverer: jest.fn(), setCharacterReplayFn: jest.fn()
}));

const queue = require('../modules/roll-worker/defer-queue');

const names = ['busstop', 'card', 'character', 'chat', 'dice-api', 'home', 'logs',
    'patreon', 'player', 'publiccard', 'roll', 'signal', 'theater'];
const sites = {
    busstop: ['bus', '/busstop', 'busstop.html'],
    card: ['card', '/card', 'characterCard.html'],
    character: ['character', '/character', 'namecard/namecard_character.html'],
    chat: ['rollbot', '/old-room-name', 'index.html'],
    home: [null, '/home', 'home.html'],
    patreon: ['patreon', '/patreon', 'patreon.html'],
    player: ['player', '/player', 'namecard/namecard_player.html'],
    publiccard: ['publiccard', '/publiccard', 'characterCardPublic.html'],
    roll: ['roll', null, 'roll.html'],
    signal: ['signal', '/signal', 'signalToNoise.html'],
    theater: [null, '/theater.html', 'theater.html']
};

let directory;
let server;
let io;
let base;
const env = { MASTER: 'false', API: '1', EXPORT_HTML_REDIRECT_HOSTS: 'logs.example', WWW_CARDTEST: 'false' };
const originals = new Map();

beforeAll(() => {
    for (const [key, value] of Object.entries(env)) {
        originals.set(key, process.env[key]);
        process.env[key] = value;
    }
});
beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'www-features-'));
    // Limit discovery to website modules. Unit tests cover the individual dice commands.
    const read = fs.readdirSync;
    jest.spyOn(fs, 'readdirSync').mockImplementation((target, ...options) =>
        target === path.join(process.cwd(), 'roll') ? [] : read(target, ...options));
});
afterEach(async () => {
    await close();
    for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file));
    fs.rmdirSync(directory);
    jest.restoreAllMocks();
    jest.clearAllMocks();
});
afterAll(() => {
    require('../modules/misc/candleDays').cleanup();
    for (const [key, value] of originals) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

async function close() {
    if (io) await new Promise(resolve => io.close(resolve));
    else if (server) await new Promise(resolve => server.close(resolve));
    io = undefined;
    server = undefined;
}

async function boot(selected, { sockets = false, line = false } = {}) {
    await close();
    for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file));
    for (const name of selected) fs.writeFileSync(path.join(directory, name + '.js'), '');
    const features = loadFeatures(directory);
    const app = createApp(features);
    if (line) {
        app.post('/', (req, res) => {
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => res.send(Buffer.concat(chunks)));
        });
    }
    server = http.createServer(app);
    if (sockets) io = attachSockets(server, features.filter(feature => feature.enabled));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
}

function request(url, { method = 'GET', host, body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(base + url, { method, headers: host ? { ...headers, host } : headers }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

async function statusOf(url, options) {
    const response = await request(url, options);
    return response.status;
}

async function bodyOf(url, options) {
    const response = await request(url, options);
    return response.body;
}

test('shipped markers and empty markers are presence-only; unknown names fail startup', () => {
    expect(loadFeatures().filter(f => f.enabled).map(f => f.name)).toEqual(names);
    fs.writeFileSync(path.join(directory, 'home.js'), 'throw Error("marker executed")');
    expect(loadFeatures(directory).filter(f => f.enabled).map(f => f.name)).toEqual(['home']);
    fs.writeFileSync(path.join(directory, 'typo.js'), '');
    expect(() => loadFeatures(directory)).toThrow('typo.js');
});

test('all enabled serves each original page through its direct URL and both host aliases', async () => {
    await boot(names);
    for (const [host, url, view] of Object.values(sites)) {
        const html = fs.readFileSync(path.join('views', view), 'utf8');
        if (url) expect(await bodyOf(url)).toBe(html);
        if (host) {
            for (const prefix of [host, host + '2']) {
                expect(await bodyOf('/', { host: prefix + '.example' })).toBe(html);
            }
        }
    }
    for (const host of ['api.example', 'api2.example']) {
        expect(await bodyOf('/', { host })).toContain('welcome to HKTRPG API');
    }
    expect(await bodyOf('/api')).toContain('welcome to HKTRPG API');
    expect(await bodyOf('/?lang=en')).toBe(await bodyOf('/old-room'));
    expect(await statusOf('/cardtest')).toBe(404);
    const theater = await request('/theater');
    expect(theater.headers['content-security-policy']).toContain('blob:');
    const shortcut = await request('/shared.html', { host: 'logs.example' });
    expect(shortcut.headers.location).toBe('/log/shared.html');
});

const endpoints = {
    chat: [['/api/local', 200], ['/api/dice-commands', 200], ['/api/autocomplete/unknown?q=abc', 404]],
    'dice-api': [['/api', 200]],
    busstop: [['/busstop/speak', 400], ['/busstop/shortcut', 400]],
    logs: [['/log/missing.html', 200]],
    theater: [['/theater', 200], ['/theater-vendor/build/three.module.js', 200], ['/api/theater/rooms/test', 503]],
    patreon: [['/api/patreon/me', 401], ['/api/patreon/validate', 401, 'POST'],
        ['/api/patreon/me/slots', 401, 'PUT'], ['/api/patreon/me/slot/0', 401, 'PATCH']]
};

test.each(names)('removing and restoring %s affects only its entries', async name => {
    const others = names.filter(item => item !== name);
    await boot(others);
    const [host, direct] = sites[name] || [];
    if (direct) expect(await statusOf(direct)).toBe(404);
    if (host) expect(await statusOf('/', { host: host + '2.example' })).toBe(404);
    for (const [url, , method] of endpoints[name] || []) expect(await statusOf(url, { method })).toBe(404);
    if (name === 'logs') expect(await statusOf('/shared.html', { host: 'logs.example' })).toBe(404);
    if (name === 'theater') expect(await statusOf('/THEATER.HTML/', { host: 'logs.example' })).toBe(404);
    if (name === 'dice-api') expect(await statusOf('/', { host: 'api.example' })).toBe(404);
    expect(await statusOf(name === 'home' ? '/player' : '/home')).toBe(200);
    const header = await bodyOf('/room/includes/header.html');
    const links = require('cheerio').load(header);
    expect(links('a[href][data-www-feature="' + name + '"]')).toHaveLength(0);
    await boot(names);
    if (direct) expect(await statusOf(direct)).toBe(200);
    if (host) expect(await statusOf('/', { host: host + '.example' })).toBe(200);
    for (const [url, status, method] of endpoints[name] || []) expect(await statusOf(url, { method })).toBe(status);
});

test('empty configuration leaves shared URLs and the LINE raw body available', async () => {
    await boot([], { sockets: true, line: true });
    expect(io).toBeUndefined();
    for (const url of ['/', '/a-room', '/home', '/theater.html', '/api/local']) expect(await statusOf(url)).toBe(404);
    for (const prefix of ['', '/room']) {
        for (const asset of ['/includes/header.html', '/common/www-i18n.js', '/common/www-locale-head.js']) {
            expect(await statusOf(prefix + asset)).toBe(200);
        }
    }
    for (const asset of ['/css/theater.css', '/scripts/theater/scene.mjs', '/includes/header.html', '/common/www-i18n.js']) {
        const nested = '/' + asset.split('/')[1] + asset;
        const direct = await request(asset);
        const room = await request(nested);
        expect(room.status).toBe(200);
        expect(room.body).toBe(direct.body);
    }
    expect(await statusOf('/api/www-i18n?lang=en')).toBe(200);
    const body = '{  "events": [] }';
    expect(await bodyOf('/', { method: 'POST', headers: { 'x-line-signature': 'fixture', 'content-type': 'application/json' }, body })).toBe(body);
});

test.each([['chat'], ['card'], ['publiccard'], ['card', 'chat', 'publiccard']].map(group => [group]))(
    'socket events and deferred delivery for %j', async selected => {
        await boot(selected, { sockets: true });
        const handlers = new Map();
        const socket = { handshake: { query: { chatHistoryProtocol: '3' }, headers: {} },
            on: (event, handler) => handlers.set(event, handler), emit: jest.fn() };
        await io.listeners('connection')[0](socket);
        for (const [owner, events] of Object.entries({ chat: ['send', 'newRoom'], card: ['getListInfo', 'rolling', 'updateCard'],
            publiccard: ['getPublicListInfo', 'publicRolling'] })) {
            for (const event of events) expect(handlers.has(event)).toBe(selected.includes(owner));
        }
        expect(queue.registerDeliverer).toHaveBeenCalledTimes(1);
        expect(queue.setCharacterReplayFn).toHaveBeenCalledTimes(selected.some(name => name !== 'chat') ? 1 : 0);
        expect(require('../modules/db/records').on).toHaveBeenCalledTimes(selected.includes('chat') ? 1 : 0);
        const deliver = queue.registerDeliverer.mock.calls[0][1];
        for (const [owner, event] of [['card', 'rolling'], ['publiccard', 'publicRolling']]) {
            const target = { connected: true, emit: jest.fn() };
            await deliver({ replyTarget: { kind: 'characterAction', eventName: event, socket: target } }, { _deferDropped: true, text: 'busy' });
            expect(target.emit).toHaveBeenCalledTimes(selected.includes(owner) ? 1 : 0);
        }
    }
);

test('home and dynamically loaded navigation use the same feature names', async () => {
    await boot(['home']);
    for (const url of ['/home', '/includes/header.html', '/room/includes/header.html']) {
        const html = await bodyOf(url);
        const $ = require('cheerio').load(html);
        expect($('a[href="https://rollbot.hktrpg.com/"]')).toHaveLength(0);
        expect($('a[href="https://discord.hktrpg.com"]').length).toBeGreaterThan(0);
        if (url.includes('header')) {
            expect($('a[href="/theater"]')).toHaveLength(0);
            expect($('a[href="/home"]').length).toBeGreaterThan(0);
        }
    }
});

test('card preview still requires both switches and theater enforces its own parser limit', async () => {
    process.env.WWW_CARDTEST = 'true';
    try {
        await boot(['card', 'theater']);
        expect(await bodyOf('/cardtest')).toBe(fs.readFileSync('views/cardtest-direct.html', 'utf8'));
        expect(await statusOf('/api/theater/roll', { method: 'POST',
            headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: 'a'.repeat(3000) }) })).toBe(413);
        await boot(['chat']);
        expect(await statusOf('/cardtest')).toBe(404);
    } finally {
        process.env.WWW_CARDTEST = 'false';
    }
});
