'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const yauzl = require('yauzl');
const { check, field, parseCaptions, WEEK } = require('./domain');

const MAX_UPLOAD = 512 * 1024 * 1024;
const AUDIO = new Set(['.flac', '.m4a', '.aac', '.wav', '.ogg', '.mp3', '.opus']);
const CLOCK = 24 * 3600 * 1000;
const BIN_TYPES = 'wav,flac,ogg,mp3,aac,mov';
function mediaRoot() {
    check(
        process.env.CAMPAIGN_MEDIA_DIR && path.isAbsolute(process.env.CAMPAIGN_MEDIA_DIR),
        503,
        '尚未設定私人媒體目錄'
    );
    return path.resolve(process.env.CAMPAIGN_MEDIA_DIR);
}
function location(id, ext) {
    check(/^[\da-f-]{36}$/.test(id) && /^\.[a-z0-9]+$/.test(ext), 400, '媒體識別碼無效');
    return path.join(mediaRoot(), id + ext);
}
function builtinFile(id) {
    return path.join(__dirname, '../../assets/campaign-music', id + '.ogg');
}
async function saveStream(input, target, limit) {
    let size = 0;
    const count = new Transform({
        transform(chunk, encoding, done) {
            size += chunk.length;
            if (size > limit) return done(Object.assign(new Error('檔案過大'), { status: 413 }));
            done(null, chunk);
        }
    });
    await fsp.mkdir(mediaRoot(), { recursive: true, mode: 0o700 });
    await pipeline(input, count, fs.createWriteStream(target, { flags: 'wx', mode: 0o600 }));
    check(size, 400, '檔案是空的');
}
function ffmpegBinary() {
    let bundled;
    try {
        bundled = require('ffmpeg-static');
    } catch {
        /* a system binary may be configured */
    }
    return process.env.CAMPAIGN_FFMPEG || (bundled && fs.existsSync(bundled) ? bundled : 'ffmpeg');
}
function runFFmpeg(args) {
    const binary = ffmpegBinary();
    return new Promise((resolve, reject) => {
        const proc = spawn(binary, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], {
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe']
        });
        const timer = setTimeout(() => proc.kill('SIGKILL'), 20 * 60 * 1000);
        proc.stderr.resume();
        proc.once('error', (err) => {
            clearTimeout(timer);
            reject(err);
        });
        proc.once('close', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve();
            else reject(new Error('音訊轉檔失敗'));
        });
    });
}
// FLAC STREAMINFO stores sample rate (20 bits) and total samples (36 bits).
async function durationFlac(filename) {
    const file = await fsp.open(filename);
    try {
        const header = Buffer.alloc(42);
        await file.read(header, 0, header.length, 0);
        check(header.toString('ascii', 0, 4) === 'fLaC', 400, '音檔格式無效');
        const rate = header.readUIntBE(18, 3) >> 4;
        const samples = Number(header.readBigUInt64BE(18) & 0xF_FF_FF_FF_FFn);
        const duration = Math.ceil((samples * 1000) / rate);
        check(
            Number.isFinite(duration) && duration > 0 && duration <= CLOCK,
            400,
            '音檔時間無效或超過 24 小時'
        );
        return duration;
    } finally {
        await file.close();
    }
}
async function convert(input, target) {
    await runFFmpeg([
        '-protocol_whitelist',
        'file,pipe',
        '-format_whitelist',
        BIN_TYPES,
        '-i',
        input,
        '-map',
        '0:a:0',
        '-vn',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-c:a',
        'flac',
        '-t',
        '86401',
        '-f',
        'flac',
        '-y',
        target
    ]);
    return durationFlac(target);
}
async function readZip(filename, visit) {
    const zip = await new Promise((resolve, reject) =>
        yauzl.open(filename, { lazyEntries: true }, (e, z) => (e ? reject(e) : resolve(z)))
    );
    try {
        await new Promise((resolve, reject) => {
            let count = 0,
                total = 0;
            zip.once('end', resolve);
            zip.once('error', reject);
            zip.on('entry', async (entry) => {
                try {
                    total += entry.uncompressedSize;
                    check(++count <= 256 && total <= 2 * MAX_UPLOAD, 413, '壓縮檔超出限制');
                    const name = path.posix.basename(entry.fileName);
                    if (AUDIO.has(path.extname(name).toLowerCase()) || /\.(vtt|srt)$/i.test(name)) {
                        const stream = await new Promise((ok, fail) =>
                            zip.openReadStream(entry, (e, s) => (e ? fail(e) : ok(s)))
                        );
                        await visit(name, stream);
                    }
                    zip.readEntry();
                } catch (error) {
                    reject(error);
                }
            });
            zip.readEntry();
        });
    } finally {
        zip.close();
    }
}
async function putCues(c, media, cues, offset = 0, part = 0) {
    for (let i = 0; i < cues.length; i += 500) {
        const writes = cues.slice(i, i + 500).map((cue, j) => {
            const id = media._id + ':' + part + ':' + (i + j);
            return {
                updateOne: {
                    filter: { _id: id },
                    update: {
                        $setOnInsert: {
                            _id: id,
                            session: media.session,
                            media: media._id,
                            created: new Date(),
                            speaker: cue.speaker || media.speaker,
                            start: cue.start + offset,
                            end: cue.end + offset,
                            text: cue.text
                        }
                    },
                    upsert: true
                }
            };
        });
        await c.cues.bulkWrite(writes);
    }
}
function sessionCues(c, session) {
    // Caption batches are staged before their upload commits. Incomplete imports stay invisible.
    return c.cues.aggregate([
        { $match: { session } },
        { $sort: { start: 1, _id: 1 } },
        {
            $lookup: {
                from: c.media.collectionName,
                localField: 'media',
                foreignField: '_id',
                as: 'source',
                pipeline: [
                    { $match: { state: { $nin: ['importing', 'discarding'] } } },
                    { $project: { _id: 1 } }
                ]
            }
        },
        { $match: { 'source.0': { $exists: true } } },
        { $project: { source: 0, created: 0 } }
    ]);
}
async function importUpload(c, session, name, speaker, input) {
    const items = [],
        files = [];
    let committed = false;
    const expires = new Date(Date.now() + WEEK);
    async function save(name, stream, allowZip) {
        const ext = path.extname(name).toLowerCase();
        const caption = ['.vtt', '.srt'].includes(ext);
        check(AUDIO.has(ext) || caption || (allowZip && ext === '.zip'), 400, '不支援的檔案格式');
        const id = randomUUID(),
            file = location(id, '.source');
        files.push(file);
        await saveStream(stream, file, caption ? 4 * 1024 * 1024 : MAX_UPLOAD);
        if (ext === '.zip') {
            await readZip(file, (child, data) => save(child, data, false));
            await fsp.unlink(file);
            return;
        }
        const row = {
            _id: id,
            campaign: session.campaign,
            session: session._id,
            name: field(name, 240),
            speaker: field(speaker || path.basename(name, ext).slice(0, 100)),
            offset: 0,
            expires,
            state: caption ? 'caption' : 'uploaded'
        };
        items.push(row);
        await c.media.insertOne({ ...row, state: 'importing', afterImport: row.state });
        if (caption) {
            const cues = parseCaptions(await fsp.readFile(file, 'utf8'), row.speaker);
            await putCues(c, row, cues);
            await fsp.unlink(file);
        }
    }
    try {
        await save(name, input, true);
        check(items.length, 400, '壓縮檔沒有支援的音軌或字幕');
        await c.media.updateMany({ _id: { $in: items.map((item) => item._id) }, state: 'importing' }, [
            { $set: { state: '$afterImport' } },
            { $unset: 'afterImport' }
        ]);
        committed = true;
        return { count: items.length, hasCaptions: items.some((item) => item.state === 'caption') };
    } catch (error) {
        if (items.length > 0) {
            const ids = items.map((x) => x._id);
            await c.cues.deleteMany({ media: { $in: ids } });
            await c.media.deleteMany({ _id: { $in: ids } });
        }
        throw error;
    } finally {
        const kept = new Set(
            items.filter((x) => x.state === 'uploaded').map((x) => location(x._id, '.source'))
        );
        for (const file of files) if (!committed || !kept.has(file)) await fsp.rm(file, { force: true });
    }
}
async function prune(c, now = new Date()) {
    const eligible = {
        expires: { $lte: now },
        state: { $ne: 'expired' },
        $nor: [{ state: { $in: ['preparing', 'working'] }, lease: { $gt: now } }]
    };
    for await (const row of c.media.find(eligible, { projection: { state: 1 } })) {
        const staging = row.state === 'importing' || row.state === 'discarding';
        const cleanupState = staging ? 'discarding' : 'purging';
        // Claim before unlinking. A worker may have extended retention since the scan.
        const claim = await c.media.updateOne(
            { ...eligible, _id: row._id, state: row.state },
            { $set: { state: cleanupState }, $unset: { token: '', lease: '' } }
        );
        if (!claim.matchedCount) continue;
        for (const ext of ['.source', '.flac', '.part'])
            await fsp.rm(location(row._id, ext), { force: true });
        if (staging) {
            await c.cues.deleteMany({ media: row._id });
            await c.media.deleteOne({ _id: row._id, state: 'discarding' });
            continue;
        }
        await c.media.updateOne({ _id: row._id, state: 'purging' }, { $set: { state: 'expired' } });
    }
    // An interrupted upload may never acquire a database row.
    const root = mediaRoot();
    for (const entry of await fsp
        .readdir(root, { withFileTypes: true })
        .catch((error) => (error.code === 'ENOENT' ? [] : Promise.reject(error)))) {
        if (!entry.isFile() || !/^[\da-f-]{36}\.(source|part|flac|ogg)$/.test(entry.name)) continue;
        const file = path.join(root, entry.name);
        const stat = await fsp.stat(file).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
        });
        if (!stat || stat.mtimeMs + WEEK > now.getTime()) continue;
        const id = entry.name.split('.')[0];
        if (
            !(await c.media.findOne({ _id: id, state: { $ne: 'expired' } })) &&
            !(await c.music.findOne({ _id: id }))
        ) {
            await fsp.rm(file, { force: true });
        }
    }
}
module.exports = {
    AUDIO,
    MAX_UPLOAD,
    mediaRoot,
    location,
    builtinFile,
    saveStream,
    ffmpegBinary,
    runFFmpeg,
    convert,
    readZip,
    putCues,
    sessionCues,
    importUpload,
    prune
};
