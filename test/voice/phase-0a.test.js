'use strict';

const { EventEmitter } = require('node:events');
const { Probe, JOIN_TIMEOUT, RUN_LIMIT } = require('../../scripts/voice-0a/probe');
const { Track, FRAME_BYTES } = require('../../scripts/voice-0a/audio');
const { settings, controls, handleButton, bindClient } = require('../../scripts/voice-0a/live');

// No network, tokens, media files, native modules or real clocks in this suite.
const guild = 'guild';
const room = 'room';
const self = 'bot';
const alice = 'synthetic-user-a';
const bob = 'synthetic-user-b';
const state = (id, channel = room, extra = {}) => ({
    user_id: id, guild_id: guild, channel_id: channel, session_id: `session-${id}`,
    member: { user: { id, bot: id === self } }, ...extra
});
function snapshot(ids) {
    return { id: guild, members: ids.map(id => state(id).member),
        voice_states: ids.map(id => ({ user_id: id, channel_id: room, session_id: `session-${id}` })) };
}

function connection() {
    const conn = new EventEmitter();
    const subscriptions = new Map();
    const sources = new Map();
    const ssrcMap = Object.assign(new EventEmitter(), { get: id => sources.get(id) });
    conn.state = { status: 'signalling' };
    conn.ready = () => {
        conn.state = { status: 'ready' };
        conn.voicePrivacyCode = 'never-log-this';
        conn.emit('stateChange', {}, conn.state);
    };
    conn.receiver = {
        subscriptions, ssrcMap,
        subscribe: jest.fn(id => {
            if (subscriptions.has(id)) return subscriptions.get(id);
            const stream = new EventEmitter();
            // Deliberately delay close to reproduce the native subscription race.
            stream.destroy = jest.fn(() => { stream.destroyed = true; });
            stream.once('close', () => {
                stream.closed = true;
                subscriptions.delete(id);
            });
            subscriptions.set(id, stream);
            const source = { userId: id, audioSSRC: subscriptions.size };
            sources.set(id, source);
            sources.set(source.audioSSRC, source);
            return stream;
        })
    };
    conn.destroy = jest.fn(() => { conn.state.status = 'destroyed'; });
    return conn;
}

function setup(ids = [alice, bob]) {
    let now = 0;
    const decode = jest.fn(packet => Buffer.alloc(FRAME_BYTES, packet[0]));
    const dispose = jest.fn();
    const report = jest.fn();
    const connect = jest.fn(connection);
    const probe = new Probe({ guild, room, self, clock: () => now, connect, report, refresh: jest.fn(),
        decoder: () => ({ decode, delete: dispose }) });
    const raw = (type, data) => probe.gateway(type, data);
    const move = (...args) => raw('VOICE_STATE_UPDATE', state(...args));
    const agree = (id, revision = probe.revision) => probe.respond(id, revision, 'agree');
    const server = (endpoint = 'mock') => raw('VOICE_SERVER_UPDATE', { guild_id: guild, endpoint });
    const advance = ms => { now += ms; probe.tick(); };
    const start = () => {
        agree(alice);
        agree(bob);
        const conn = probe.run.conn;
        move(self);
        server();
        conn.ready();
        probe.tick();
        return conn;
    };
    raw('READY', {});
    if (ids) raw('GUILD_CREATE', snapshot(ids));
    return { probe, raw, move, server, agree, advance, start, connect, report, decode, dispose };
}

describe('V01 / V02 trusted roster and consent', () => {
    test('no snapshot, missing profile and other bot block consent', () => {
        const h = setup(null);
        h.move(alice);
        h.move(bob);
        expect(h.agree(alice)).toBe(false);
        h.raw('GUILD_CREATE', { id: guild, voice_states: [state(alice), state(bob)] });
        expect(h.agree(bob)).toBe(false);
        h.raw('GUILD_CREATE', snapshot([alice, bob]));
        h.move('other', room, { member: { user: { id: 'other', bot: true } } });
        expect(h.agree(bob)).toBe(false);
        expect(h.connect).not.toHaveBeenCalled();
    });

    test('nine of ten, evicted profiles, mute toggles, duplicates, rejection and stale consent', () => {
        const ids = Array.from({ length: 10 }, (_, n) => `person-${n}`);
        const h = setup(null);
        const data = snapshot(ids);
        h.raw('GUILD_CREATE', data);
        data.members.splice(0, 10); // No subsequent dependence on the guild member cache.
        for (const id of ids.slice(0, 9)) h.agree(id);
        h.move(ids[0], room, { member: undefined, self_mute: true, self_deaf: true });
        h.agree(ids[0]);
        expect(h.probe.consent.size).toBe(9);
        expect(h.connect).not.toHaveBeenCalled();
        const old = h.probe.revision;
        h.probe.respond(ids[9], old, 'reject');
        expect(h.probe.consent.size).toBe(0);
        expect(h.agree(ids[9], old)).toBe(false);
        expect(h.connect).not.toHaveBeenCalled();
    });

    test('same headcount, new member or new session invalidates previously granted consent', () => {
        const h = setup();
        h.agree(alice);
        h.move(bob, null);
        h.move('new');
        h.agree('new');
        expect(h.probe.members.size).toBe(2);
        expect(h.connect).not.toHaveBeenCalled();
        h.move(alice, room, { session_id: 'rejoined' });
        expect(h.probe.consent.size).toBe(0);
        expect(h.agree('outsider')).toBe(false);
    });

    test('member arrives while joining, late ready cannot subscribe', () => {
        const h = setup();
        h.agree(alice);
        h.agree(bob);
        const conn = h.probe.run.conn;
        h.move('new');
        conn.ready();
        h.probe.tick();
        expect(conn.destroy).toHaveBeenCalled();
        expect(conn.receiver.subscribe).not.toHaveBeenCalled();
    });

    test('replay does not reopen, new Identify requires another snapshot', () => {
        const h = setup();
        const conn = h.start();
        const stale = conn.receiver.subscriptions.get(alice);
        h.probe.disconnect(true);
        h.move('new');
        conn.ready();
        stale.emit('data', Buffer.from([1]));
        expect(h.decode).not.toHaveBeenCalled();
        expect(h.probe.eligible()).toBe(false);
        h.raw('RESUMED', {});
        expect(h.probe.members.size).toBe(3);
        expect(h.probe.authorized()).toBe(false);
        h.raw('READY', {});
        expect(h.probe.trusted).toBe(false);
        h.raw('GUILD_CREATE', snapshot([alice, bob]));
        expect(h.probe.eligible()).toBe(true);
    });

    test('voice events elsewhere on the same shard do not change local consent', () => {
        const h = setup();
        h.agree(alice);
        const revision = h.probe.revision;
        for (let i = 0; i < 100; i++) {
            h.raw('VOICE_STATE_UPDATE', state(`other-${i}`, 'other-room', { guild_id: 'other-guild' }));
        }
        expect(h.probe.revision).toBe(revision);
        expect([...h.probe.consent]).toEqual([alice]);
        expect([...h.probe.members.keys()]).toEqual([alice, bob]);
    });

    test('unavailable invalidates snapshot, delete ends probe', () => {
        const h = setup();
        h.start();
        h.raw('GUILD_DELETE', { id: guild, unavailable: true });
        expect(h.probe.trusted).toBe(false);
        expect(h.probe.run).toBeNull();
        h.raw('GUILD_CREATE', snapshot([alice, bob]));
        expect(h.probe.eligible()).toBe(true);
        h.raw('GUILD_DELETE', { id: guild });
        expect(h.probe.closed).toBe(true);
    });
});

describe('handshake and fail-closed recovery', () => {
    test.each(['state-first', 'server-first'])('%s waits for both and DAVE', order => {
        const h = setup();
        h.agree(alice);
        expect(h.connect).not.toHaveBeenCalled();
        h.agree(bob);
        const conn = h.probe.run.conn;
        const events = order === 'state-first' ? [() => h.move(self), h.server] : [h.server, () => h.move(self)];
        events[0]();
        h.probe.tick();
        expect(conn.receiver.subscribe).not.toHaveBeenCalled();
        events[1]();
        conn.state.status = 'ready';
        h.probe.tick();
        expect(conn.receiver.subscribe).not.toHaveBeenCalled();
        conn.ready();
        h.advance(6);
        expect(h.probe.run.started).toBe(6);
        expect(conn.receiver.subscribe).toHaveBeenCalledTimes(2);
        expect(h.probe.members.size).toBe(2);
    });

    test.each(['neither', 'state', 'server', 'stuck'])('timeout cleans up %s', outcome => {
        const h = setup();
        h.agree(alice);
        h.agree(bob);
        const conn = h.probe.run.conn;
        if (outcome === 'server' || outcome === 'stuck') h.server();
        if (outcome === 'state' || outcome === 'stuck') h.move(self);
        h.advance(JOIN_TIMEOUT);
        expect(conn.destroy).toHaveBeenCalledTimes(1);
        expect(h.probe.run).toBeNull();
        expect(h.report.mock.calls[0][0]).toMatchObject({ status: 'signalling', reason: 'join-timeout', subscriptions: 0 });
    });

    test('full room failure releases all consent', () => {
        const h = setup();
        h.connect.mockImplementation(() => { throw new Error('full'); });
        h.agree(alice);
        h.agree(bob);
        expect(h.probe.reason).toBe('join-failed');
        expect(h.probe.consent.size).toBe(0);
        expect(controls(h.probe).content).toContain('空位');
    });

    test('null endpoint waits for reallocation', () => {
        const h = setup();
        h.start();
        h.server(null);
        h.move(self, null);
        expect(h.probe.eligible()).toBe(false);
        h.server();
        expect(h.probe.eligible()).toBe(true);
        expect(h.probe.run).toBeNull();
    });

    test.each(['reject', 'stop', 'new-member', 'voice', 'gateway', 'decryption', 'mapping', 'timeout', 'dave'])(
        '%s invalidates streams before late data', cause => {
            const h = setup();
            const conn = h.start();
            const a = conn.receiver.subscriptions.get(alice);
            const simulate = {
                'new-member': () => h.move('other'),
                voice: () => conn.emit('stateChange', {}, { status: 'connecting' }),
                gateway: () => h.probe.disconnect(false),
                decryption: () => a.emit('error', new Error('sensitive error')),
                mapping: () => conn.receiver.ssrcMap.emit('update', null, { userId: 'unexpected' }),
                timeout: () => h.advance(RUN_LIMIT),
                dave: () => { conn.voicePrivacyCode = null; h.advance(1); }
            };
            if (simulate[cause]) simulate[cause]();
            else h.probe.respond(alice, h.probe.revision, cause);
            a.emit('data', Buffer.from([1]));
            expect(h.decode).not.toHaveBeenCalled();
            expect(h.dispose).toHaveBeenCalledTimes(2);
            expect(conn.destroy).toHaveBeenCalledTimes(1);
            expect(h.probe.run).toBeNull();
            expect(JSON.stringify(h.report.mock.calls)).not.toMatch(/synthetic-user|never-log|sensitive/);
        });

    test('signalling retry invalidates the round before the SDK finishes its callback', async () => {
        const h = setup();
        const conn = h.start();
        const a = conn.receiver.subscriptions.get(alice);
        conn.state = { status: 'signalling' };
        conn.emit('stateChange', {}, conn.state);
        expect(h.probe.run).toBeNull();
        expect(h.probe.consent.size).toBe(0);
        a.emit('data', Buffer.from([1]));
        expect(h.decode).not.toHaveBeenCalled();
        expect(conn.destroy).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(conn.destroy).toHaveBeenCalledTimes(1);
    });

    test('different SSRC for the same speaker before the first packet aborts the round', () => {
        const h = setup();
        h.agree(alice);
        h.agree(bob);
        const { receiver } = h.probe.run.conn;
        receiver.ssrcMap.emit('update', undefined, { userId: alice, audioSSRC: 1 });
        receiver.ssrcMap.emit('update', undefined, { userId: alice, audioSSRC: 2 });
        expect(h.probe.reason).toBe('source-changed');
        expect(receiver.subscribe).not.toHaveBeenCalled();
    });

    test('rapid resubscription waits for close, old listeners cannot kill new tracks', () => {
        const h = setup();
        const old = h.start();
        const [a, b] = old.receiver.subscriptions.values();
        h.probe.respond(bob, h.probe.revision, 'stop');
        h.move(self, null);
        expect(h.agree(alice)).toBe(false);
        a.emit('close');
        expect(h.agree(bob)).toBe(false);
        b.emit('close');
        const next = h.start();
        a.emit('error', new Error('late'));
        a.emit('data', Buffer.from([1]));
        old.emit('error', new Error('late'));
        next.receiver.subscriptions.get(alice).emit('data', Buffer.from([2]));
        expect(h.decode).toHaveBeenCalledTimes(1);
        expect(h.probe.run.conn).toBe(next);
    });
});

describe('V03 timing, source identity and short answers', () => {
    test('independent tracks, three overlaps and short reply after silence', () => {
        const h = setup();
        const conn = h.start();
        const [a, b] = conn.receiver.subscriptions.values();
        const say = stream => stream.emit('data', Buffer.from([2]));
        say(a);
        h.advance(1000);
        say(b);
        for (let i = 0; i < 3; i++) {
            h.advance(1000);
            say(a);
            say(b);
        }
        h.advance(30_000);
        say(b);
        h.probe.stop('done');
        const [first, second] = h.report.mock.calls[0][0].tracks;
        expect(first.activeSeconds).toEqual([0, 2, 3, 4]);
        expect(second.activeSeconds).toEqual([1, 2, 3, 4, 34]);
        expect(second.sequenceSkips).toBeNull();
        expect(second.maxIntervalMs).toBe(30_000);
    });

    test('a known missing frame across sequence wrap is separate from arrival time', () => {
        const track = new Track({ decode: () => Buffer.alloc(FRAME_BYTES) });
        for (const [sequence, timestamp, elapsed] of [[65_535, 0, 0], [0, 960, 20], [2, 2880, 60]]) {
            track.receive({ payload: Buffer.from([1]), sequence, timestamp }, elapsed);
        }
        expect(track.metrics).toMatchObject({ decodedMs: 60, rtpEnd: 2880, maxIntervalMs: 40, active: 0, sequenceSkips: 1 });
    });

    test('another source cannot populate either track', () => {
        const h = setup();
        const conn = h.start();
        conn.receiver.subscriptions.get(alice).emit('data', { payload: Buffer.from([1]), ssrc: 2 });
        expect(h.decode).not.toHaveBeenCalled();
        expect(h.probe.reason).toBe('source-changed');
    });

    test('bad decoder output aborts without writing the payload to the report', () => {
        const h = setup();
        const conn = h.start();
        h.decode.mockReturnValue(Buffer.alloc(0));
        conn.receiver.subscriptions.get(alice).emit('data', Buffer.from('private-payload'));
        expect(h.probe.reason).toBe('decode-error');
        expect(JSON.stringify(h.report.mock.calls)).not.toContain('private-payload');
    });

    test('three full cycles need fresh approvals, reject previous controls and old streams', () => {
        const h = setup();
        for (let n = 0; n < 3; n++) {
            const rev = h.probe.revision;
            const conn = h.start();
            const streams = [...conn.receiver.subscriptions.values()];
            for (const stream of streams) stream.emit('data', Buffer.from([3]));
            h.move(bob, null);
            for (const stream of streams) stream.emit('close');
            h.move(self, null);
            h.move(bob);
            expect(h.agree(alice, rev)).toBe(false);
            expect(h.probe.consent.size).toBe(0);
        }
        expect(h.decode).toHaveBeenCalledTimes(6);
        expect(h.report).toHaveBeenCalledTimes(3);
    });
});

describe('private entry point', () => {
    const config = { guild, room, text: 'text' };
    const env = { VOICE_0A_TOKEN: 'dummy', VOICE_0A_APP: '100000000000000001',
        VOICE_0A_GUILD: '100000000000000002', VOICE_0A_ROOM: '100000000000000003', VOICE_0A_TEXT: '100000000000000004' };
    test('default, ordinary Jest, CI and partial config cannot log in, even with a token', () => {
        expect(() => settings([], env)).toThrow('disabled');
        for (const flags of [{ CI: 'true' }, { JEST_WORKER_ID: '1' }, { NODE_ENV: 'test' }]) {
            expect(() => settings(['--live'], { ...env, ...flags })).toThrow('disabled');
        }
        expect(() => settings(['--live'], { ...env, VOICE_0A_ROOM: env.VOICE_0A_TEXT })).toThrow('configuration');
        expect(settings(['--live'], env).self).toBe(env.VOICE_0A_APP);
    });

    test('controls distinguish joining, active and stopped, never trust a forwarded button', () => {
        const h = setup();
        const panel = { id: 'panel' };
        const click = { isButton: () => true, user: { id: alice }, message: panel, guildId: guild,
            channelId: config.text, customId: `v0a:${h.probe.revision}:agree`, reply: jest.fn() };
        for (const other of [{ guildId: 'wrong' }, { channelId: 'wrong' }, { message: { id: 'other' } },
            { user: { id: 'outsider' } }, { user: { id: alice, bot: true } }]) {
            handleButton(h.probe, config, panel, { ...click, ...other });
        }
        expect(h.probe.consent.size).toBe(0);
        handleButton(h.probe, config, panel, click);
        expect(click.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: 64 }));
        h.agree(bob);
        expect(controls(h.probe).content).toContain('尚未開始錄音');
        h.move(self);
        h.server();
        h.probe.run.conn.ready();
        h.probe.tick();
        expect(controls(h.probe).content).toContain('已開始錄音');
        handleButton(h.probe, config, panel, { ...click, customId: 'v0a:0:stop' });
        expect(controls(h.probe).content).toContain('錄音已停止');
        expect(h.probe.run).toBeNull();
    });
});

describe('isolated client wiring without a login method', () => {
    const tick = () => new Promise(resolve => setImmediate(resolve));
    let runtime;
    let output;
    beforeEach(() => {
        runtime = new EventEmitter();
        output = jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(async () => {
        runtime.emit('SIGINT');
        await tick();
        output.mockRestore();
    });

    async function panelFixture({ limit = 3, allowed = true, loginId = self } = {}) {
        const config = { guild, self, room, text: 'text' };
        const panel = { id: 'panel', edit: jest.fn().mockResolvedValue() };
        const send = jest.fn().mockResolvedValue(panel);
        const channels = new Map([
            ['text', { type: 'text', send }],
            [room, { type: 'voice', userLimit: limit, permissionsFor: () => ({ has: () => allowed }) }]
        ]);
        const leave = jest.fn();
        const sendVoice = jest.fn().mockReturnValue(true);
        const server = { id: guild, channels: { cache: channels }, members: { me: {} }, shard: { send: leave },
            voiceAdapterCreator: () => ({ sendPayload: sendVoice, destroy: jest.fn() }) };
        const client = Object.assign(new EventEmitter(), {
            guilds: { cache: new Map([[guild, server]]) }, user: { id: loginId },
            destroy: jest.fn().mockResolvedValue()
        });
        const join = jest.fn(connection);
        bindClient(config, client, {
            ChannelType: { GuildText: 'text', GuildVoice: 'voice' },
            PermissionFlagsBits: { ViewChannel: 1, Connect: 2 }, joinVoiceChannel: join
        }, runtime);
        const dispatch = (t, d) => client.emit('raw', { t, d });
        dispatch('READY', { user: client.user, guilds: [{ id: guild }] });
        dispatch('GUILD_CREATE', snapshot([alice, bob]));
        client.emit('clientReady');
        await tick();
        const view = () => panel.edit.mock.calls.at(-1)[0];
        const click = (id, index = 0) => client.emit('interactionCreate', {
            isButton: () => true, message: panel, guildId: guild, channelId: 'text', user: { id },
            customId: view().components[0].components[index].custom_id, reply: jest.fn().mockResolvedValue()
        });
        return { client, join, leave, send, sendVoice, dispatch, click, view };
    }

    test('the wrong application is disconnected before posting a panel', async () => {
        const h = await panelFixture({ loginId: 'different' });
        expect(h.client.destroy).toHaveBeenCalledTimes(1);
        expect(h.send).not.toHaveBeenCalled();
        expect(runtime.exitCode).toBe(1);
    });

    test.each([{ limit: 2 }, { allowed: false }])('actual room gate refuses %j', async options => {
        const h = await panelFixture(options);
        h.click(alice);
        h.click(bob);
        await tick();
        expect(h.join).not.toHaveBeenCalled();
        expect(h.view().content).toContain('錄音沒有開始');
    });

    test('buttons, guarded adapter, shard outage and shutdown use the same round', async () => {
        const h = await panelFixture();
        h.click(alice);
        expect(h.join).not.toHaveBeenCalled();
        h.click(bob);
        await tick();
        expect(h.join).toHaveBeenCalledTimes(1);
        const options = h.join.mock.calls[0][0];
        expect(options).toMatchObject({ guildId: guild, channelId: room, selfDeaf: false, selfMute: true, daveEncryption: true });
        const adapter = options.adapterCreator({});
        const request = channel => adapter.sendPayload({ op: 4, d: { channel_id: channel } });
        expect(request('other-room')).toBe(false);
        expect(request(room)).toBe(true);
        expect(request(room)).toBe(false);
        expect(request(null)).toBe(true);
        expect(h.sendVoice).toHaveBeenCalledTimes(2);
        adapter.destroy();
        expect(h.view().content).toContain('尚未開始錄音');
        h.dispatch('VOICE_STATE_UPDATE', state(self));
        h.client.emit('shardReconnecting');
        const conn = h.join.mock.results[0].value;
        expect(conn.destroy).toHaveBeenCalledTimes(1);
        h.dispatch('RESUMED', {});
        h.client.emit('shardResume');
        expect(h.leave).toHaveBeenCalledWith(expect.objectContaining({ d: expect.objectContaining({ channel_id: null }) }));
        h.dispatch('VOICE_STATE_UPDATE', state(self, null));
        await tick();
        expect(h.view().content).toContain('已同意 0');
        runtime.emit('SIGTERM');
        await tick();
        expect(h.view().components).toEqual([]);
        expect(h.client.destroy).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(output.mock.calls)).not.toContain(alice);
    });
});
