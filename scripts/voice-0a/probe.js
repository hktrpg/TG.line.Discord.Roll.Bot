'use strict';

const { Track } = require('./audio');

const JOIN_TIMEOUT = 20_000;
const RUN_LIMIT = 300_000;

// A VoiceConnection may send another join from inside its close handler.
// Only the first join for this /join may reach the Gateway. Always allow leaving.
function singleJoin(create, room) {
    return methods => {
        const adapter = create(methods);
        let joined = false;
        return {
            destroy: () => adapter.destroy(),
            sendPayload(payload) {
                if (payload.d.channel_id !== null) {
                    if (joined || payload.d.channel_id !== room) return false;
                    joined = true;
                }
                return adapter.sendPayload(payload);
            }
        };
    };
}

// One private guild, one room. All invalidations are synchronous, before any UI / I/O.
class Probe {
    constructor({ guild, room, self, connect, decoder, report, refresh, leave, clock = () => Math.round(performance.now()) }) {
        this.guild = guild;
        this.room = room;
        this.self = self;
        this.connect = connect;
        this.decoder = decoder;
        this.report = report;
        this.refresh = refresh;
        this.clock = clock;
        this.members = new Map();
        this.leave = leave;
        this.leaving = false;
        this.revision = 0;
        this.round = 0;
        this.trusted = false;
        this.online = false;
        this.awaitingServer = false;
        this.botRoom = null;
        this.closed = false;
        this.closing = new Set();
        this.reason = 'initial';
        this.run = null;
    }

    trustedRoom() {
        return !this.closed && this.online && !this.awaitingServer && this.trusted && this.members.size > 0 &&
            [...this.members.values()].every(member => member.human);
    }

    join(id) {
        if (!this.trustedRoom() || !this.members.has(id) || this.botRoom || this.leaving ||
            this.closing.size > 0 || this.run) return false;
        this.beginConnection();
        this.refresh();
        return Boolean(this.run);
    }

    requestStop(id) {
        if (this.closed || !this.run || !this.members.get(id)?.human) return false;
        this.stop('participant');
        return true;
    }

    gateway(type, data) {
        if (this.closed) return;
        if (type === 'READY') {
            this.online = true;
            this.awaitingServer = false;
            this.trusted = false;
            this.members.clear();
            this.botRoom = null;
            this.stop('identify');
        } else if (type === 'RESUMED') {
            this.online = true;
            this.refresh();
        } else if (type === 'GUILD_CREATE' && data.id === this.guild) {
            this.members.clear();
            this.botRoom = null;
            this.trusted = !data.unavailable && Array.isArray(data.voice_states);
            if (this.trusted) {
                const users = new Map((data.members || []).map(m => [m.user.id, m.user]));
                for (const state of data.voice_states) {
                    this.update(state, users.get(state.user_id), true);
                }
            }
            this.stop('snapshot');
            if (this.trusted) this.leaving = Boolean(this.botRoom);
        } else if (type === 'GUILD_DELETE' && data.id === this.guild) {
            this.trusted = false;
            this.members.clear();
            this.stop(data.unavailable ? 'unavailable' : 'deleted', !data.unavailable);
        } else if (type === 'VOICE_STATE_UPDATE' && data.guild_id === this.guild) {
            this.update(data, data.member?.user, false);
        } else if (type === 'VOICE_SERVER_UPDATE' && data.guild_id === this.guild) {
            if (!data.endpoint) {
                this.awaitingServer = true;
                this.stop('endpoint-removed');
            } else if (this.awaitingServer) {
                this.awaitingServer = false;
                this.refresh();
            } else if (this.run?.started != null) this.stop('server-changed');
            else this.event('server');
        }
    }

    disconnect(recoverable) {
        this.online = false;
        if (!recoverable) this.trusted = false;
        this.stop(recoverable ? 'reconnecting' : 'disconnect', !recoverable);
    }

    update(state, user, snapshot) {
        const id = state.user_id;
        if (id === this.self) {
            this.botRoom = state.channel_id;
            if (snapshot) return;
            if (this.botRoom === null) this.leaving = false;
            if (!this.run) {
                // A late self-state after cancellation is never a new join request.
                if (this.botRoom && this.online) this.leave?.();
                this.refresh();
            } else if (this.botRoom !== this.room || state.self_deaf || state.deaf ||
                !state.session_id || (this.run.session && state.session_id !== this.run.session)) {
                this.run.left = this.botRoom === null;
                this.stop('bot-moved');
            } else {
                this.run.session = state.session_id;
                this.event('state');
            }
            return;
        }
        const before = this.members.get(id);
        if (state.channel_id === this.room) {
            const same = before && before.session === state.session_id;
            const human = Boolean(id && state.session_id &&
                (user ? user.id === id && !user.bot : same && before.human));
            if (same && before.human === human) return;
            this.members.set(id, { human, session: state.session_id });
        } else if (!this.members.delete(id)) return;
        if (snapshot) return;
        const run = this.run;
        if (run) {
            if (!this.trustedRoom() || (before && this.members.has(id))) return this.stop('membership');
            if (run.started !== null) {
                if (before) this.retire(run, id);
                else {
                    try { this.subscribe(run, id); } catch { return this.stop('subscribe-failed'); }
                }
            }
        }
        this.refresh();
    }

    event(kind) {
        const run = this.run;
        if (run && !run.events.some(e => e.kind === kind)) {
            run.events.push({ kind, ms: this.clock() - run.joined });
        }
    }

    beginConnection() {
        this.revision++;
        const run = { round: ++this.round, joined: this.clock(), events: [], tracks: new Map(), sources: new Map(),
            finished: [], retiredSources: new Set(), received: 0, started: null,
            packets: 0, voiceReady: false, dave: false, networkSteps: [] };
        this.run = run;
        try {
            const conn = this.connect();
            run.conn = conn;
            const fail = why => { if (this.run === run) this.stop(why); };
            conn.on('error', () => fail('voice-error'));
            conn.on('stateChange', (_, next) => {
                if (this.run !== run) return;
                if (next.networking && run.networking !== next.networking) {
                    run.networking = next.networking;
                    const observe = state => {
                        if (this.run === run && run.networkSteps.length < 32) {
                            run.networkSteps.push({ stage: state.code, ms: this.clock() - run.joined });
                        }
                    };
                    observe(next.networking.state);
                    next.networking.on('stateChange', (_, state) => observe(state));
                }
                if (next.status === 'ready') run.voiceReady = true;
                else if (run.voiceReady || ['destroyed', 'disconnected', 'signalling'].includes(next.status)) fail('voice-lost');
            });
            conn.receiver.ssrcMap.on('update', (old, data) => {
                if (this.run !== run) return;
                if (!this.members.get(data.userId)?.human || !Number.isInteger(data.audioSSRC) ||
                    run.retiredSources.has(data.audioSSRC) ||
                    (old && old.userId !== data.userId)) return fail('unknown-source');
                const last = run.sources.get(data.userId);
                if (last !== undefined && last !== data.audioSSRC) return fail('source-changed');
                run.sources.set(data.userId, data.audioSSRC);
            });
            conn.receiver.ssrcMap.on('delete', data => {
                if (run.sources.has(data.userId) || run.tracks.has(data.userId)) fail('source-left');
            });
        } catch {
            this.stop('join-failed');
        }
    }

    tick() {
        const run = this.run;
        if (!run) return;
        const now = this.clock();
        if (run.started !== null) {
            if (!run.conn.voicePrivacyCode) this.stop('dave-lost');
            else if (now - run.started >= RUN_LIMIT) this.stop('time-limit');
            return;
        }
        if (now - run.joined >= JOIN_TIMEOUT) return this.stop('join-timeout');
        if (run.announcing || run.events.length !== 2 || run.conn.state.status !== 'ready' || !run.conn.voicePrivacyCode) return;
        if (!this.trustedRoom() || this.botRoom !== this.room || this.closing.size > 0) return this.stop('unverified');
        // The control channel must display the recording notice before accepting a packet.
        run.announcing = true;
        this.refresh(() => {
            if (this.run !== run || run.started !== null) return;
            if (this.clock() - run.joined >= JOIN_TIMEOUT || !this.trustedRoom() || this.botRoom !== this.room ||
                run.conn.state.status !== 'ready' || !run.conn.voicePrivacyCode) return this.stop('unverified');
            run.dave = true;
            try {
                for (const id of this.members.keys()) this.subscribe(run, id);
                run.started = this.clock();
            } catch {
                this.stop('subscribe-failed');
            }
        });
    }

    retire(run, id) {
        const track = run.tracks.get(id);
        if (!track) return;
        run.tracks.delete(id);
        if (run.sources.has(id)) run.retiredSources.add(run.sources.get(id));
        run.sources.delete(id);
        if (track.stream && !track.stream.closed) {
            this.closing.add(track.stream);
            track.stream.destroy();
        }
        track.close();
        run.finished.push({ ...track.metrics, sourceMapped: track.ssrc !== undefined });
    }

    subscribe(run, id) {
        const receiver = run.conn.receiver;
        if (receiver.subscriptions.has(id)) throw new Error('subscription still exists');
        const track = new Track(this.decoder());
        track.metrics.track = run.finished.length + run.tracks.size + 1;
        run.tracks.set(id, track);
        const stream = receiver.subscribe(id);
        track.stream = stream;
        const current = () => this.run === run && run.tracks.get(id) === track;
        const fail = why => { if (current()) this.stop(why); };
        stream.on('error', () => fail('stream-error'));
        stream.once('close', () => {
            this.closing.delete(stream);
            if (current()) fail('stream-closed');
            else if (this.closing.size === 0) this.refresh();
        });
        stream.on('data', packet => {
            if (!current() || run.started === null) return;
            run.received++;
            if (!run.conn.voicePrivacyCode || !this.trustedRoom() || !this.members.has(id) || this.botRoom !== this.room || this.clock() - run.started >= RUN_LIMIT) {
                fail('unverified');
                return;
            }
            const source = receiver.ssrcMap.get(id);
            const ssrc = Buffer.isBuffer(packet) ? source?.audioSSRC : packet?.ssrc;
            if (!Number.isInteger(ssrc) || run.retiredSources.has(ssrc) ||
                source?.audioSSRC !== ssrc || receiver.ssrcMap.get(ssrc)?.userId !== id ||
                (run.sources.has(id) && run.sources.get(id) !== ssrc)) {
                fail('source-changed');
                return;
            }
            run.sources.set(id, ssrc);
            track.ssrc = ssrc;
            try {
                const elapsed = this.clock() - run.started;
                run.packets++;
                const last = track.metrics.lastMs;
                const before = track.metrics.decodedMs;
                const active = track.receive(packet, elapsed);
                const durations = track.metrics.durationCounts ??= {};
                const duration = track.metrics.decodedMs - before;
                durations[duration] = (durations[duration] ?? 0) + 1;
                // Arrival gaps are not proof of loss. Keep only relative marker times.
                if (last !== null && elapsed - last > 150) {
                    const gaps = track.metrics.arrivalGapsMs ??= [];
                    if (gaps.length < 100) gaps.push([last, elapsed]);
                    else track.metrics.truncated = true;
                }
                if (active !== Boolean(track.speaking)) {
                    track.speaking = active;
                    const changes = track.metrics.activityMs ??= [];
                    if (changes.length < 1000) changes.push(elapsed);
                    else track.metrics.truncated = true;
                }
                if (active) {
                    const second = Math.floor(elapsed / 1000);
                    if (track.lastSecond !== second) {
                        track.lastSecond = second;
                        (track.metrics.activeSeconds ??= []).push(second);
                    }
                }
            } catch {
                fail('decode-error');
            }
        });
    }

    stop(reason, final = false) {
        const boundary = this.clock();
        const run = this.run;
        this.run = null; // Invalidate every old callback before disposing any handle.
        this.closed ||= final;
        this.revision++;
        this.reason = reason;
        this.wasRecording = run?.started != null;
        const stopMs = this.clock() - boundary;
        if (run) {
            const status = run.conn?.state.status;
            const network = run.conn?.state.networking?.state;
            const ping = run.conn?.ping;
            if (run.conn && !run.left) this.leaving = true;
            for (const id of run.tracks.keys()) this.retire(run, id);
            const tracks = run.finished.sort((a, b) => a.track - b.track);
            if (reason === 'voice-lost' && status === 'signalling') {
                // 0.19.2 still uses state.adapter after emitting signalling. Invalidate now,
                // let singleJoin deny the retry, and dispose once the SDK callback returns.
                this.closing.add(run.conn);
                queueMicrotask(() => {
                    if (run.conn.state.status !== 'destroyed') run.conn.destroy();
                    this.closing.delete(run.conn);
                    this.refresh();
                });
            } else if (run.conn && status !== 'destroyed') run.conn.destroy();
            this.report({ round: run.round, reason, status, events: run.events, stopMs, dave: run.dave,
                networkSteps: run.networkSteps, networkStage: network?.code ?? null, voiceWsPingMs: ping?.ws ?? null, udpPingMs: ping?.udp ?? null,
                elapsedMs: boundary - run.joined, startedAfterMs: run.started === null ? null : run.started - run.joined,
                subscriptions: tracks.length, received: run.received, delivered: run.packets, tracks,
                decoded: tracks.reduce((sum, t) => sum + t.packets, 0), bufferedByApp: 0,
                udpPackets: null, detectionMs: null, persisted: 0, uploaded: 0 });
        }
        this.refresh();
    }
}

module.exports = { Probe, singleJoin, JOIN_TIMEOUT, RUN_LIMIT };
