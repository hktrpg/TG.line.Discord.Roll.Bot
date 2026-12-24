'use strict';

// Only the isolated package installs these modules. The ARM job verifies their runtime availability.
/* eslint n/no-missing-require: ["error", { "allowModules": ["@discordjs/voice","@snazzah/davey"] }] */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openCodec, Track, FRAME_BYTES, active } = require('./audio');

const PCM = ['-ar', '48000', '-ac', '2', '-f', 's16le'];
function ff(args, input) {
    const result = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], {
        input, timeout: 30_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024
    });
    if (result.status !== 0) throw new Error('ffmpeg');
    return result.stdout;
}

function roundTrip(pcm) {
    const ogg = ff([...PCM, '-i', 'pipe:0', '-c:a', 'libopus', '-f', 'ogg', 'pipe:1'], pcm);
    const decoded = ff(['-f', 'ogg', '-i', 'pipe:0', ...PCM, 'pipe:1'], ogg);
    if (decoded.length !== pcm.length || (active(pcm) && !active(decoded))) throw new Error('round-trip');
}

function preflight() {
    const lock = require('./package-lock.json').packages;
    const voice = require('@discordjs/voice');
    const dave = require('@snazzah/davey');
    const session = new dave.DAVESession(dave.DAVE_PROTOCOL_VERSION, '100000000000000001', '100000000000000002');
    try {
        if (session.getSerializedKeyPackage().length === 0) throw new Error('dave');
    } finally {
        session.reset();
    }
    const codec = openCodec();
    const decoder = new Track(openCodec().instance);
    try {
        const known = Buffer.alloc(FRAME_BYTES);
        known.writeInt16LE(20_000, 0); // A single test impulse, never played or saved.
        if (!decoder.receive(codec.encode(known), 0) || decoder.metrics.decodedMs !== 20) throw new Error('codec');
        roundTrip(known);
        const versions = {};
        for (const name of ['discord.js', '@discordjs/voice', '@snazzah/davey', codec.name]) {
            versions[name] = lock[`node_modules/${name}`]?.version;
        }
        return { platform: process.platform, os: os.release(), arch: process.arch,
            libc: process.report.getReport().header.glibcVersionRuntime ?? 'unknown',
            node: process.version, lockVersions: versions, voice: voice.version,
            daveProtocol: dave.DAVE_PROTOCOL_VERSION, daveLocalInit: true,
            codec: codec.name, nativeFailure: codec.nativeFailure,
            ffmpeg: ff(['-version']).toString().split(/\s+/)[2], ffmpegRoundTrip: true };
    } finally {
        decoder.close();
        codec.instance.delete?.();
    }
}

function* groups(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const tracks = entries.filter(e => e.isFile() && /\.flac$/i.test(e.name));
    if (tracks.length > 0) yield tracks.map(e => path.join(dir, e.name));
    for (const entry of entries) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) yield* groups(path.join(dir, entry.name));
    }
}

// Aggregate only. A directory and a matching offset do not establish speaker identity or synchrony.
function probe(dir, offset = 600) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !fs.statSync(dir).isDirectory()) throw new Error('input');
    const result = { groups: 0, files: 0, fallbackGroups: 0, frames: 0,
        activeFiles: 0, inputActiveFrames: 0, outputActiveFrames: 0, multiTrackBins: 0 };
    for (const files of groups(dir)) {
        const counts = new Uint16Array(750);
        let start = offset;
        // Pick one common position for every track, even for short sessions.
        for (const file of files) {
            const info = spawnSync('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe',
                '-f', 'flac', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file],
            { timeout: 10_000, windowsHide: true });
            const seconds = Number(info.stdout?.toString().trim());
            if (info.status !== 0 || !Number.isFinite(seconds) || seconds < start + 15) {
                start = 0;
                result.fallbackGroups++;
                break;
            }
        }
        result.groups++;
        for (const file of files) {
            const pcm = ff(['-ss', String(start), '-protocol_whitelist', 'file,pipe', '-f', 'flac',
                '-i', file, '-t', '15', '-map', '0:a:0', ...PCM, 'pipe:1']);
            if (pcm.length < FRAME_BYTES) throw new Error('empty');
            const encoder = openCodec();
            const track = new Track(openCodec().instance);
            try {
                for (let j = 0; j < Math.floor(pcm.length / FRAME_BYTES); j++) {
                    const frame = pcm.subarray(j * FRAME_BYTES, (j + 1) * FRAME_BYTES);
                    if (active(frame)) result.inputActiveFrames++;
                    if (track.receive(encoder.encode(frame), j * 20)) counts[j]++;
                }
                const m = track.metrics;
                if (m.decodedMs !== 20 * m.packets) throw new Error('duration');
                if (!result.activeFiles && m.active) roundTrip(pcm);
                result.files++;
                result.frames += m.packets;
                result.outputActiveFrames += m.active;
                if (m.active) result.activeFiles++;
            } finally {
                track.close();
                encoder.instance.delete?.();
                pcm.fill(0);
            }
        }
        for (const n of counts) if (n >= 2) result.multiTrackBins++;
    }
    if (!result.files || !result.activeFiles) throw new Error('no signal');
    return result;
}

if (require.main === module) {
    try {
        const [mode, dir, offset] = process.argv.slice(2);
        if (!['--preflight', '--craig'].includes(mode)) throw new Error('mode');
        console.log(JSON.stringify(preflight()));
        if (mode === '--craig') console.log(JSON.stringify(probe(dir, offset === undefined ? 600 : Number(offset))));
    } catch (error) {
        const reason = ['ffmpeg', 'round-trip', 'dave', 'codec', 'input', 'empty', 'duration', 'no signal', 'mode'];
        console.error('Offline check failed:', reason.includes(error.message) ? error.message : 'check dependencies or input');
        process.exitCode = 1;
    }
}
module.exports = { preflight, probe };
