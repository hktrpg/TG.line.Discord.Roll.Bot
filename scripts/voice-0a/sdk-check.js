'use strict';

// Only the isolated package installs these modules. The ARM job verifies their runtime availability.
/* eslint n/no-missing-require: ["error", { "allowModules": ["@discordjs/voice"] }] */

// Exercise the installed stream, cache and codec implementations. No Client, socket or credential.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { VoiceReceiver, joinVoiceChannel } = require('@discordjs/voice');
const { GuildMemberManager, VoiceStateManager, Options } = require('discord.js');
const { openCodec, FRAME_BYTES } = require('./audio');
const { Probe, singleJoin, JOIN_TIMEOUT } = require('./probe');

async function check() {
    const config = { self: 'self', guild: 'test', room: 'voice' };
    const players = ['first', 'second'];
    const members = players.map(id => ({ user: { id } }));
    const states = players.map(id => ({ user_id: id, session_id: id, channel_id: config.room }));
    const cache = Options.cacheWithLimits({ GuildMemberManager: 10, VoiceStateManager: 0 });
    const users = cache(GuildMemberManager, [], GuildMemberManager);
    const voices = cache(VoiceStateManager, [], VoiceStateManager);
    const reports = [];
    const probe = new Probe({
        ...config, refresh: done => done?.(), report: result => reports.push(result),
        decoder: () => openCodec().instance,
        connect() {
            const conn = Object.assign(new EventEmitter(), {
                state: { status: 'ready' }, voicePrivacyCode: 'simulated', destroy() {}
            });
            conn.receiver = new VoiceReceiver(conn);
            return conn;
        }
    });
    probe.gateway('READY', {});
    probe.gateway('GUILD_CREATE', { id: config.guild, members, voice_states: states });
    for (const item of members) users.set(item.user.id, item);
    for (const item of states) voices.set(item.user_id, item);
    for (let index = 0; index < 12; index++) users.set(`other-${index}`, {});
    assert.equal(voices.size, 0);
    assert.equal(users.has(players[0]), false);
    assert.equal(probe.members.size, 2);

    const test = Buffer.alloc(FRAME_BYTES);
    test.writeInt16LE(20_000, 0);
    for (let cycle = 0; cycle < 3; cycle++) {
        assert.ok(probe.join(players[0]));
        probe.gateway('VOICE_STATE_UPDATE', { guild_id: config.guild, channel_id: config.room,
            user_id: config.self, session_id: 'mock' });
        probe.gateway('VOICE_SERVER_UPDATE', { guild_id: config.guild, endpoint: 'mock' });
        probe.tick();
        const { receiver } = probe.run.conn;
        for (const [i, id] of players.entries()) {
            receiver.ssrcMap.update({ userId: id, audioSSRC: i + 1 });
            const encoder = openCodec();
            try {
                for (let k = 0; k <= i; k++) receiver.subscriptions.get(id).push(encoder.encode(test));
            } finally {
                encoder.instance.delete?.();
            }
        }
        await nextTurn();
        probe.stop('fixture');
        await nextTurn();
        assert.equal(receiver.subscriptions.size, 0);
        assert.deepEqual(reports[cycle].tracks.map(track => track.packets), [1, 2]);
        assert.ok(reports[cycle].tracks.every(track => track.active > 0));
        probe.gateway('VOICE_STATE_UPDATE', { guild_id: config.guild, channel_id: null, user_id: config.self });
    }
    // Drive the pinned SDK's own close path against an in-memory adapter. No server
    // or state packet is injected, so a voice WebSocket cannot be constructed.
    const payloads = [];
    const adapter = singleJoin(() => ({
        destroy() {},
        sendPayload(packet) { payloads.push(packet.d.channel_id); return true; }
    }), config.room);
    probe.connect = () => joinVoiceChannel({ guildId: config.guild, channelId: config.room,
        selfDeaf: false, selfMute: true, adapterCreator: adapter });
    assert.ok(probe.join(players[0]));
    const { conn } = probe.run;
    conn.onNetworkingClose(1006);
    assert.equal(probe.run, null);
    assert.equal(probe.join(players[1]), false);
    await nextTurn();
    assert.equal(conn.state.status, 'destroyed');
    assert.deepEqual(payloads, [config.room, null]);
    // Exercise both orderings of the installed adapter handlers. Intercept only
    // the final networking step so the SDK cannot construct a voice WebSocket.
    for (const order of ['state-first', 'server-first']) {
        let methods;
        let now = 0;
        let readyToConfigure = 0;
        let result;
        const handshake = new Probe({
            ...config, clock: () => now, report: data => { result = data; }, refresh: () => {},
            connect() {
                const voice = joinVoiceChannel({ guildId: config.guild, channelId: config.room,
                    selfDeaf: false, selfMute: true, adapterCreator: singleJoin(callbacks => {
                        methods = callbacks;
                        return { destroy() {}, sendPayload: () => true };
                    }, config.room) });
                assert.equal(typeof voice.configureNetworking, 'function');
                voice.configureNetworking = () => {
                    if (voice.packets.state && voice.packets.server?.endpoint) readyToConfigure++;
                };
                return voice;
            }
        });
        handshake.gateway('READY', {});
        handshake.gateway('GUILD_CREATE', { id: config.guild, members, voice_states: states });
        assert.ok(handshake.join(players[0]));
        const state = { guild_id: config.guild, channel_id: config.room, user_id: config.self, session_id: 'mock' };
        const server = { guild_id: config.guild, endpoint: 'test.invalid' };
        const sendState = () => {
            handshake.gateway('VOICE_STATE_UPDATE', state);
            methods.onVoiceStateUpdate(state);
        };
        const sendServer = () => {
            handshake.gateway('VOICE_SERVER_UPDATE', server);
            methods.onVoiceServerUpdate(server);
        };
        for (const send of order === 'state-first' ? [sendState, sendServer] : [sendServer, sendState]) {
            now += 10;
            send();
        }
        const voice = handshake.run.conn;
        if (order === 'state-first') assert.equal(readyToConfigure, 1);
        if (readyToConfigure) handshake.stop('before-network');
        else {
            now = JOIN_TIMEOUT;
            handshake.tick();
            assert.equal(result.reason, 'join-timeout');
        }
        assert.equal(voice.state.status, 'destroyed');
        assert.equal(result.subscriptions, 0);
        console.log(JSON.stringify({ order, readyToConfigure, events: result.events,
            reason: result.reason, status: result.status, elapsedMs: result.elapsedMs }));
    }
    console.log('Offline SDK: cache eviction, one /join, two isolated decoder streams, three cleanups and blocked automatic rejoin passed.');
}

if (require.main === module) {
    check().catch(error => {
        console.error('Offline SDK check failed:', error.name);
        process.exitCode = 1;
    });
}
