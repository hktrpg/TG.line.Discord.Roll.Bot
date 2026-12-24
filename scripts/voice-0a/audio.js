'use strict';

// Only the isolated package installs these modules. The ARM job verifies their runtime availability.
/* eslint n/no-missing-require: ["error", { "allowModules": ["@discordjs/opus","opusscript"] }] */

// Keep one independent decoder per stream. PCM is inspected synchronously and never stored.
const RATE = 48_000;
const CHANNELS = 2;
const FRAME_BYTES = 960 * CHANNELS * 2;
const THRESHOLD = 32_768 * 10 ** (-50 / 20);

function openCodec() {
    try {
        const { OpusEncoder } = require('@discordjs/opus');
        const instance = new OpusEncoder(RATE, CHANNELS);
        return { name: '@discordjs/opus', instance, encode: pcm => instance.encode(pcm) };
    } catch (error) {
        const OpusScript = require('opusscript');
        const instance = new OpusScript(RATE, CHANNELS, OpusScript.Application.AUDIO);
        return {
            name: 'opusscript', nativeFailure: error.code || 'native-init', instance,
            encode: pcm => instance.encode(pcm, 960)
        };
    }
}

function active(pcm) {
    let energy = 0;
    for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
    return energy > (pcm.length / 2) * THRESHOLD ** 2;
}

class Track {
    constructor(decoder) {
        this.decoder = decoder;
        this.metrics = { packets: 0, active: 0, decodedMs: 0, firstMs: null, lastMs: null,
            firstActiveMs: null, lastActiveMs: null, maxIntervalMs: 0, sequenceSkips: null };
    }

    receive(packet, elapsedMs) {
        const raw = Buffer.isBuffer(packet);
        const payload = raw ? packet : packet.payload;
        if (!Buffer.isBuffer(payload) || payload.length === 0 || payload.length > 3828) throw new Error('packet');
        const pcm = this.decoder.decode(payload);
        if (pcm.length === 0 || pcm.length % 4 !== 0) throw new Error('pcm');
        const m = this.metrics;
        m.firstMs ??= elapsedMs;
        if (m.lastMs !== null) m.maxIntervalMs = Math.max(m.maxIntervalMs, elapsedMs - m.lastMs);
        m.lastMs = elapsedMs;
        m.packets++;
        m.decodedMs += pcm.length / (RATE * CHANNELS * 2 / 1000);
        // Only count observed forward jumps. Late packets and silence are not proof of loss.
        if (!raw && Number.isInteger(packet.sequence)) {
            m.sequenceSkips ??= 0;
            const step = this.previous === undefined ? 1 : (packet.sequence - this.previous) & 0xFF_FF;
            if (step > 0 && step < 32_768) {
                m.sequenceSkips += step - 1;
                this.previous = packet.sequence;
            }
            if (Number.isInteger(packet.timestamp)) {
                m.rtpStart ??= packet.timestamp;
                m.rtpEnd = packet.timestamp;
            }
        }
        if (!active(pcm)) return false;
        m.active++;
        m.firstActiveMs ??= elapsedMs;
        m.lastActiveMs = elapsedMs;
        return true;
    }

    close() {
        this.decoder?.delete?.();
        this.decoder = null;
    }
}

module.exports = { Track, active, openCodec, FRAME_BYTES };
