'use strict';
// Original short instrumental scores. Re-render with the same FFmpeg used by the journal.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { runFFmpeg } = require('../modules/campaign/media');
const scores = [
    ['lantern', 76, [50, 57, 60, 64, 62, 57, 53, 52], [50, 46, 48, 45]],
    ['footsteps', 132, [50, 57, 62, 65, 64, 62, 58, 57], [38, 41, 43, 45]],
    ['hearth', 84, [55, 62, 67, 69, 71, 67, 64, 62], [43, 48, 40, 50]],
    ['signal', 90, [42, 54, 61, 63, 61, 54, 49, 47], [30, 35, 32, 37]]
];
const sine = Math.sin,
    tau = 2 * Math.PI;
const hz = (note) => 440 * 2 ** ((note - 69) / 12);
async function main() {
    const directory = path.join(__dirname, '../assets/campaign-music');
    await fs.mkdir(directory, { recursive: true });
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'journal-score-'));
    const rate = 24_000;
    try {
        for (const [name, bpm, melody, bass] of scores) {
            const beat = 60 / bpm,
                beats = 64;
            const samples = Buffer.alloc(Math.round(beats * beat * rate) * 2);
            for (let i = 0; i < samples.length / 2; i++) {
                const t = i / rate,
                    b = Math.floor(t / beat),
                    local = t - b * beat;
                const root = hz(bass[Math.floor(b / 4) % 4]);
                const note = hz(melody[(b + Math.floor(b / 16) * 2) % melody.length]);
                const pluck =
                    (1 - Math.exp(-local * 90)) * Math.exp(-local * (name === 'footsteps' ? 9 : 5));
                const lead = pluck * (sine(tau * note * local) + 0.28 * sine(tau * 2 * note * local));
                const chordTime = (b % 4) * beat + local;
                const pad =
                    Math.min(1, chordTime * 4, (4 * beat - chordTime) * 4) *
                    (sine(tau * root * t) + 0.45 * sine(tau * root * 1.5 * t));
                const pulse =
                    name === 'footsteps'
                        ? Math.exp(-local * 22) *
                          sine(tau * (48 * local + 1.5 * (1 - Math.exp(-20 * local))))
                        : 0;
                const fade = Math.min(1, t * 2, (beats * beat - t) * 2);
                samples.writeInt16LE(Math.round(fade * (lead * 4200 + pad * 3000 + pulse * 4100)), i * 2);
            }
            const raw = path.join(temp, name + '.pcm');
            await fs.writeFile(raw, samples);
            await runFFmpeg([
                '-f',
                's16le',
                '-ar',
                String(rate),
                '-ac',
                '1',
                '-i',
                raw,
                '-c:a',
                'libopus',
                '-b:a',
                '32k',
                '-y',
                path.join(directory, name + '.ogg')
            ]);
            await fs.unlink(raw);
        }
    } finally {
        await fs.rmdir(temp);
    }
}
main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
