'use strict';

const { execFile } = require('node:child_process');
const { readFile, writeFile, stat, statfs, truncate } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { viplevelCheckGroup, viplevelCheckUser } = require('../modules/patreon/veryImportantPerson');
const { acquireVideoLease, reserveVideoQuota } = require('../modules/chat/social-video-quota');
const { readPrimaryMedia, postVideoLength, downloadPostVideo, downloadPostImages } = require('../modules/chat/social-post-media');
const { findSocialVideoLink, handleSocialVideo, formatSocialVideoSuccess, VideoAttachmentReadError } = require('../modules/chat/social-video');
const { socialVideoInput, telegramVideoReply } = require('../modules/chat/telegram-social-video');

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));
jest.mock('../modules/chat/social-video-tools', () => ({
    getVideoExecutables: () => ({ ytDlp: 'yt-dlp', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }),
}));
jest.mock('node:fs/promises', () => ({
    ...jest.requireActual('node:fs/promises'), readFile: jest.fn(), statfs: jest.fn(),
}));
jest.mock('node:os', () => ({
    ...jest.requireActual('node:os'), platform: () => 'linux', availableParallelism: () => 2, loadavg: () => [0, 0, 0],
}));
jest.mock('../modules/chat/social-video-quota', () => ({ acquireVideoLease: jest.fn(), reserveVideoQuota: jest.fn() }));
jest.mock('../modules/chat/social-post-media', () => ({
    ...jest.requireActual('../modules/chat/social-post-media'),
    readPrimaryMedia: jest.fn(), postVideoLength: jest.fn(), downloadPostVideo: jest.fn(), downloadPostImages: jest.fn(),
}));
jest.mock('../modules/patreon/veryImportantPerson', () => ({
    viplevelCheckGroup: jest.fn(),
    viplevelCheckUser: jest.fn(),
}));

const originalEnv = process.env;
let sourceFormats;
const scratchRoot = tmpdir();
const facebookReel = 'https://www.facebook.com/reel/123';
const videoAttachment = [{
    file: expect.any(String), name: 'social-video.mp4', contentType: 'video/mp4', dimensions: { width: 720, height: 1280 },
}];
let sourceBytes;
let videoDuration;
let inputVideoMetadata;
let outputVideoMetadata;
let refund;
let release;

beforeEach(() => {
    sourceFormats = [];
    process.env = {
        ...originalEnv,
        SOCIAL_VIDEO_TELEGRAM_GROUP_IDS: '-100123',
        SOCIAL_VIDEO_DISCORD_GUILD_IDS: '456',
        SOCIAL_VIDEO_DM_ENABLED: 'false',
        SOCIAL_VIDEO_GROUP_COMMAND_ENABLED: 'false',
        SOCIAL_VIDEO_TMP_DIR: scratchRoot,
    };
    delete process.env.SOCIAL_VIDEO_ENABLED;
    viplevelCheckGroup.mockResolvedValue(1);
    viplevelCheckUser.mockResolvedValue(1);
    refund = jest.fn().mockResolvedValue();
    release = jest.fn().mockResolvedValue();
    acquireVideoLease.mockResolvedValue({ release });
    reserveVideoQuota.mockResolvedValue({ refund });
    readPrimaryMedia.mockResolvedValue(null);
    statfs.mockResolvedValue({ type: 0x01_02_19_94, blocks: 16_384, bavail: 16_384, bsize: 4096 });
    readFile.mockImplementation((file, encoding) => String(file).endsWith('.info.json')
        ? jest.requireActual('node:fs/promises').readFile(file, encoding)
        : Promise.resolve(file === '/proc/meminfo' ? 'MemAvailable: 1048576 kB' : 'max'));
    sourceBytes = 5;
    videoDuration = 10;
    inputVideoMetadata = {};
    outputVideoMetadata = {};
    execFile.mockImplementation((command, args, options, callback) => {
        if (command === 'ffprobe') {
            const metadata = args.at(-1).endsWith('social-video.mp4') ? outputVideoMetadata : inputVideoMetadata;
            callback(null, { stdout: JSON.stringify({
                streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280, avg_frame_rate: '30/1', ...metadata }],
                format: { duration: videoDuration },
            }) });
            return;
        }
        const output = args.at(-1);
        if (command === 'yt-dlp') {
            if (args.includes('--dump-pages')) return callback(null, { stdout: '' });
            if (args.includes('--skip-download')) {
                const file = args[args.indexOf('--output') + 1].replace('%(ext)s', 'info.json');
                void writeFile(file, JSON.stringify({ formats: sourceFormats })).then(() => callback(null, { stdout: '' }), callback);
                return;
            }
            const source = args[args.indexOf('--output') + 1];
            void writeFile(source, 'video').then(() => truncate(source, sourceBytes)).then(() => callback(null, { stdout: '' }), callback);
        } else {
            void writeFile(output, 'video').then(() => callback(null, { stdout: '' }), callback);
        }
    });
});

afterEach(() => {
    jest.restoreAllMocks();
    jest.resetAllMocks();
    process.env = originalEnv;
});

function telegram(options = {}) {
    return {
        platform: 'Telegram',
        groupId: -100_123,
        userId: 123,
        text: '.video ' + facebookReel,
        sendMedia: jest.fn().mockResolvedValue(),
        sendText: jest.fn().mockResolvedValue(),
        ...options,
    };
}

const instagramUrl = 'https://www.instagram.com/p/PhotoSet123/';
function instagramRequest(count, options = {}, size = 128) {
    const urls = Array.from({ length: count }, (_, index) => 'https://scontent.cdninstagram.com/' + (index + 1) + '.jpg');
    readPrimaryMedia.mockResolvedValue({ kind: 'images', urls });
    downloadPostImages.mockImplementationOnce(async (requested, directory) => {
        const photos = [];
        for (const url of requested) {
            const name = new URL(url).pathname.slice(1);
            const file = join(directory, name);
            await writeFile(file, 'photo');
            await truncate(file, size);
            photos.push({ file, name, contentType: 'image/jpeg' });
        }
        return photos;
    });
    return telegram({ text: '.video ' + instagramUrl + '?img_index=13&avpt=example', deleteCommand: jest.fn(), ...options });
}

test.each([
    ['Telegram', -100_123, 20, [10, 10]],
    ['Discord', '456', 20, [10, 10]],
    ['Telegram', -100_123, 11, [10, 1]],
    ['Discord', '456', 13, [10, 3]],
    ['Telegram', -100_123, 10, [10]],
    ['Discord', '456', 1, [1]],
])('%s group %s delivers %i Instagram photos in order under one quota', async (platform, groupId, count, sizes) => {
    const request = instagramRequest(count, { platform, groupId });
    await handleSocialVideo(request);
    expect(readPrimaryMedia).toHaveBeenCalledWith(expect.objectContaining({ url: instagramUrl }), expect.any(Number));
    const batches = request.sendMedia.mock.calls.map(([input]) => input);
    expect(batches.map(batch => batch.attachments.length)).toEqual(sizes);
    expect(batches.every(batch => batch.url === instagramUrl)).toBe(true);
    const files = batches.flatMap(batch => batch.attachments);
    expect(files.map(file => file.name)).toEqual(Array.from({ length: count }, (_, i) => i + 1 + '.jpg'));
    for (const { file } of files) await expect(stat(file)).rejects.toHaveProperty('code', 'ENOENT');
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(request.deleteCommand.mock.invocationCallOrder[0]).toBeGreaterThan(request.sendMedia.mock.invocationCallOrder.at(-1));
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
    expect(refund).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(execFile).not.toHaveBeenCalled();
});

test('Discord also splits large photos at the message byte budget', async () => {
    const request = instagramRequest(20, { platform: 'Discord', groupId: '456' }, 3 * 1024 * 1024);
    await handleSocialVideo(request);
    expect(request.sendMedia.mock.calls.map(([input]) => input.attachments.length)).toEqual([6, 6, 6, 2]);
    expect(request.sendMedia.mock.calls.at(-1)[0].batch).toMatchObject({ start: 19, end: 20, total: 20 });
});

test('Discord leaves an attachment slot for its source file on very long links', async () => {
    const request = instagramRequest(20, {
        platform: 'Discord', groupId: '456', text: '.video https://www.instagram.com/p/' + 'a'.repeat(2000) + '/',
    });
    await handleSocialVideo(request);
    expect(request.sendMedia.mock.calls.map(([input]) => input.attachments.length)).toEqual([9, 9, 2]);
});

test('does not present a partial Instagram download as a complete post', async () => {
    readPrimaryMedia.mockResolvedValue({ kind: 'incomplete' });
    const request = telegram({ text: '.video ' + instagramUrl, deleteCommand: jest.fn() });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/未能.*完整.*貼文附件/));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledWith({ keepUpload: false });
});

test('does not send half an album when a CDN download fails and removes staged photos', async () => {
    const urls = Array.from({ length: 20 }, (_, i) => 'https://scontent.cdninstagram.com/' + (i + 1) + '.jpg');
    readPrimaryMedia.mockResolvedValue({ kind: 'images', urls });
    const fetch = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(Uint8Array.from([0xFF, 0xD8, 0xFF, 1])))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
    downloadPostImages.mockImplementationOnce(jest.requireActual('../modules/chat/social-post-media').downloadPostImages);
    const request = telegram({ text: '.video ' + instagramUrl, deleteCommand: jest.fn() });
    await handleSocialVideo(request);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/20 張.*未有傳送相片.*403/s));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledWith({ keepUpload: false });
    await expect(stat(downloadPostImages.mock.calls[0][1])).rejects.toHaveProperty('code', 'ENOENT');
});

test.each([
    'https://www.instagram.com/p/example/',
    'https://www.threads.com/@author/post/example',
    'https://www.facebook.com/author/posts/123/',
    'https://x.com/example/status/123',
    'https://www.reddit.com/comments/abc/',
    'https://www.tiktok.com/@example/photo/123',
])('does not truncate photo sets at 4 or 20 for %s', async url => {
    process.env.SOCIAL_VIDEO_THREADS_ENABLED = 'true';
    const urls = Array.from({ length: 23 }, (_, i) => 'https://scontent.cdninstagram.com/' + i + '.jpg');
    readPrimaryMedia.mockResolvedValue({ kind: 'images', urls });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(Uint8Array.from([0xFF, 0xD8, 0xFF, 1])));
    downloadPostImages.mockImplementation(jest.requireActual('../modules/chat/social-post-media').downloadPostImages);
    const request = telegram({ text: '.video ' + url });
    await handleSocialVideo(request);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.sendMedia.mock.calls.map(([x]) => x.attachments.length)).toEqual([10, 10, 3]);
    expect(request.sendMedia.mock.calls.flatMap(([x]) => x.attachments.map(a => a.name)))
        .toEqual(urls.map((_, i) => 'social-photo-' + (i + 1) + '.jpg'));
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
});

test.each([['Discord', '456'], ['Telegram', -100_123]])('%s sends every large video, clearing scratch between batches', async (platform, groupId) => {
    const items = Array.from({ length: 5 }, (_, i) => ({ video: true, url: 'https://video.twimg.com/' + i + '.mp4' }));
    readPrimaryMedia.mockResolvedValue({ kind: 'album', items });
    const request = telegram({ platform, groupId, text: '.video https://x.com/example/status/123', deleteCommand: jest.fn() });
    const names = [];
    let previous;
    downloadPostVideo.mockImplementation(async (_url, file) => {
        if (previous) await expect(stat(previous)).rejects.toHaveProperty('code', 'ENOENT');
        await writeFile(file, 'source');
    });
    const mockTool = execFile.getMockImplementation();
    execFile.mockImplementation((cmd, args, options, callback) => {
        if (cmd !== 'ffmpeg') return mockTool(cmd, args, options, callback);
        const file = args.at(-1);
        void writeFile(file, 'video').then(() => truncate(file, 16 * 1024 * 1024)).then(() => callback(null, {}), callback);
    });
    request.sendMedia.mockImplementation(async ({ attachments }) => {
        previous = attachments[0].file;
        names.push(...attachments.map(item => item.name));
    });
    await handleSocialVideo(request);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(names).toEqual(items.map((_, i) => 'social-video-' + (i + 1) + '.mp4'));
    expect(request.sendMedia).toHaveBeenCalledTimes(5);
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
});

test('keeps the original positions of mixed photos and videos across a message boundary', async () => {
    const items = Array.from({ length: 13 }, (_, i) => i % 2
        ? { video: true, url: 'https://video.twimg.com/' + i + '.mp4' }
        : { image: 'https://pbs.twimg.com/media/' + i + '.jpg' });
    readPrimaryMedia.mockResolvedValue({ kind: 'album', items });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(Uint8Array.from([0xFF, 0xD8, 0xFF])));
    downloadPostImages.mockImplementation(jest.requireActual('../modules/chat/social-post-media').downloadPostImages);
    downloadPostVideo.mockImplementation((_url, file) => writeFile(file, 'clip'));
    const request = telegram({ text: '.video https://www.threads.com/@author/post/example' });
    process.env.SOCIAL_VIDEO_THREADS_ENABLED = 'true';
    await handleSocialVideo(request);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.sendMedia.mock.calls.map(([x]) => x.attachments.length)).toEqual([10, 3]);
    expect(request.sendMedia.mock.calls.flatMap(([x]) => x.attachments.map(file => file.name))).toEqual(
        items.map((item, i) => item.video ? 'social-video-' + (i + 1) + '.mp4' : 'social-photo-' + (i + 1) + '.jpg'));
    expect(request.sendMedia.mock.calls[1][0].batch).toEqual({ start: 11, end: 13, total: 13, photos: false });
});

test('reports confirmed progress on a later download failure and never sends the remainder', async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ video: true, watchId: String(i + 100) }));
    readPrimaryMedia.mockResolvedValue({ kind: 'album', items });
    const tool = execFile.getMockImplementation();
    execFile.mockImplementation((cmd, args, options, callback) => {
        if (args.at(-1) === 'https://www.facebook.com/watch/?v=110') return callback(new Error('missing clip'));
        return tool(cmd, args, options, callback);
    });
    const request = telegram({ text: '.video https://www.facebook.com/author/posts/123/', deleteCommand: jest.fn() });
    await handleSocialVideo(request);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/已確認傳送 10 項附件.*共 12/));
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
    expect(execFile.mock.calls.some(([, args]) => args.at(-1) === 'https://www.facebook.com/watch/?v=111')).toBe(false);
});

test.each([['Telegram', -100_123], ['Discord', '456']])('%s recovers both X photos after embed 403 and no video', async (platform, groupId) => {
    const id = '2137799494121259272';
    const url = 'https://x.com/markopwk550/status/' + id;
    const photos = ['first', 'second'].map(name => 'https://pbs.twimg.com/media/' + name + '.jpg');
    const result = {
        __typename: 'Tweet', rest_id: id,
        legacy: { id_str: id, extended_entities: { media: photos.map(media_url_https => ({ type: 'photo', media_url_https })) } },
    };
    const page = Buffer.from(JSON.stringify({ data: { tweetResult: { result } } })).toString('base64');
    const actual = jest.requireActual('../modules/chat/social-post-media');
    readPrimaryMedia.mockImplementationOnce(actual.readPrimaryMedia);
    downloadPostImages.mockImplementationOnce(actual.downloadPostImages);
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 403 }))
        .mockImplementation(async () => new Response(Uint8Array.from([0xFF, 0xD8, 0xFF, 1])));
    execFile.mockImplementationOnce((_command, _args, _options, callback) => {
        callback(Object.assign(new Error('No video could be found in this tweet'), { code: 1, stdout: page + '\n' }));
    });
    const request = telegram({ platform, groupId, text: '.video ' + url + '?AN=sample&s=46', deleteCommand: jest.fn() });
    await handleSocialVideo(request);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(request.sendMedia.mock.calls[0][0].attachments.map(a => a.name)).toEqual(['social-photo-1.jpg', 'social-photo-2.jpg']);
    expect(fetcher.mock.calls.slice(1).map(([link]) => link)).toEqual(photos);
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls[0][1]).toEqual(expect.arrayContaining(['--simulate', '--dump-pages', '--ignore-config', '--no-cache-dir', url]));
    expect(execFile.mock.calls[0][1].at(-1)).toBe(url);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
    expect(refund).not.toHaveBeenCalled();
    await expect(stat(downloadPostImages.mock.calls[0][1])).rejects.toHaveProperty('code', 'ENOENT');
});

test.each([
    ['Telegram', -100_123, 4, 20],
    ['Discord', '456', 1, 20],
    ['Telegram', -100_123, 20, 4],
    ['Discord', '456', 20, 0],
])('%s keeps the full X gallery (case %#)', async (platform, groupId, preview, extracted) => {
    const id = '2137959034422776174';
    const url = 'https://x.com/gognaa/status/' + id;
    const media = Array.from({ length: 20 }, (_, i) => ({
        type: 'photo', media_url_https: 'https://pbs.twimg.com/media/photo-' + (i + 1) + '.jpg',
    }));
    const actual = jest.requireActual('../modules/chat/social-post-media');
    readPrimaryMedia.mockImplementationOnce(actual.readPrimaryMedia);
    downloadPostImages.mockImplementation(actual.downloadPostImages);
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ id_str: id, mediaDetails: media.slice(0, preview) }))
        .mockImplementation(async () => new Response(Uint8Array.from([0xFF, 0xD8, 0xFF])));
    const result = {
        __typename: 'Tweet', rest_id: id,
        legacy: { id_str: id, extended_entities: { media: media.slice(0, extracted) } },
    };
    const stdout = extracted ? Buffer.from(JSON.stringify({ data: { tweetResult: { result } } })).toString('base64') : '';
    execFile.mockImplementationOnce((_cmd, _args, _opts, done) => done(Object.assign(new Error('No video'), { code: 1, stdout })));
    const request = telegram({
        platform, groupId, text: String.raw`.video https\://x.com/gognaa/status/${id}?R5=sample&s=46` + '\u00A0', deleteCommand: jest.fn(),
    });
    request.sendMedia.mockImplementation(async ({ attachments }) => platform === 'Telegram'
        ? attachments.map(() => ({ message_id: 1 })) : { attachments: attachments.map(a => ({ filename: a.name })) });
    await handleSocialVideo(request);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.sendMedia.mock.calls.map(([m]) => [m.url, m.batch?.start, m.batch?.end, m.batch?.total])).toEqual([
        [url, 1, 10, 20], [url, 11, 20, 20],
    ]);
    expect(fetcher.mock.calls.slice(1).map(([link]) => link)).toEqual(media.map(item => item.media_url_https));
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
});

test('retries a timed-out X metadata lookup once and reads the gallery even on the diagnostic stream', async () => {
    const id = '2137959034422776174';
    const media = Array.from({ length: 20 }, (_, i) => ({ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/' + i + '.jpg' }));
    const result = { __typename: 'Tweet', rest_id: id, legacy: { id_str: id, extended_entities: { media } } };
    const page = Buffer.from(JSON.stringify({ data: { tweetResult: { result } } })).toString('base64');
    const actual = jest.requireActual('../modules/chat/social-post-media');
    readPrimaryMedia.mockImplementationOnce(actual.readPrimaryMedia);
    downloadPostImages.mockImplementation(actual.downloadPostImages);
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 403 }))
        .mockImplementation(async () => new Response(Uint8Array.from([0xFF, 0xD8, 0xFF])));
    execFile.mockImplementationOnce((_cmd, _args, _opts, done) => done(Object.assign(new Error('timeout'), { killed: true })))
        .mockImplementationOnce((_cmd, _args, _opts, done) => done(Object.assign(new Error('No video'), {
            code: 1, stdout: '', stderr: page + '\nERROR: [twitter] ' + id + ': No video could be found in this tweet',
        })));
    const request = telegram({ text: '.video https://x.com/gognaa/status/' + id });
    await handleSocialVideo(request);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.sendMedia.mock.calls.map(([m]) => m.attachments.length)).toEqual([10, 10]);
    expect(execFile.mock.calls.map(([, args]) => args.includes('--dump-pages'))).toEqual([true, true]);
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
});

test.each([
    ['No video could be found in this tweet', /X.*附件清單.*稍後/],
    ['Unable to download JSON metadata: HTTP Error 429', /X.*429.*稍後/],
    ['Unable to download JSON metadata: HTTP Error 403', /X.*403.*公開/],
    ['Unable to download JSON metadata: timed out', /重試後.*X.*附件清單.*稍後/],
])('explains an X failure without leaking page data or charging quota (%s)', async (detail, expected) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    execFile.mockImplementation((_cmd, args, _opts, done) => done(Object.assign(new Error('Download failed'), {
        code: 1, stdout: args.includes('--dump-pages') ? 'PRIVATE_PAGE_DATA' : '', stderr: 'ERROR: [twitter] 123: ' + detail,
    })));
    const request = telegram({ text: '.video https://x.com/gognaa/status/123', deleteCommand: jest.fn() });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(expected));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('PRIVATE_PAGE_DATA');
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledTimes(detail.includes('HTTP Error') ? 1 : 2);
});

test.each([true, false])('never sends a short X gallery when the longer record is incomplete (preview longer: %s)', async previewLonger => {
    const photo = { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/first.jpg' };
    const longer = [photo, { type: 'photo', media_url_https: 'https://example.org/media/invalid.jpg' }];
    const result = {
        __typename: 'Tweet', rest_id: '123',
        legacy: { id_str: '123', extended_entities: { media: previewLonger ? [photo] : longer } },
    };
    const stdout = Buffer.from(JSON.stringify({ data: { tweetResult: { result } } })).toString('base64');
    execFile.mockImplementationOnce((_cmd, _args, _opts, done) => done(null, { stdout }));
    readPrimaryMedia.mockImplementationOnce(jest.requireActual('../modules/chat/social-post-media').readPrimaryMedia);
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
        id_str: '123', mediaDetails: previewLonger ? longer : [photo],
    }));
    const request = telegram({ text: '.video https://x.com/user/status/123', deleteCommand: jest.fn() });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('完整'));
    expect(downloadPostImages).not.toHaveBeenCalled();
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
});

test.each([['Telegram', -100_123], ['Discord', '456']])('album review: %s recovers every X photo and video even when the preview is empty', async (platform, groupId) => {
    const photo = n => ({ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/' + n + '.jpg' });
    const movie = n => ({ type: 'video', video_info: { variants: [
        { content_type: 'video/mp4', url: 'https://video.twimg.com/' + n + '.mp4' },
    ] } });
    const record = media => Buffer.from(JSON.stringify({ data: { tweetResult: { result: {
        __typename: 'Tweet', rest_id: '123', legacy: { id_str: '123', extended_entities: { media } },
    } } } })).toString('base64');
    const output = [record([photo(1)]), record([photo(1), movie(2), movie(3), photo(4)])].join('\n');
    const actual = jest.requireActual('../modules/chat/social-post-media');
    readPrimaryMedia.mockImplementationOnce(actual.readPrimaryMedia);
    downloadPostImages.mockImplementation(actual.downloadPostImages);
    downloadPostVideo.mockImplementation((_url, file) => writeFile(file, 'video'));
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ id_str: '123', mediaDetails: [] }))
        .mockImplementation(async () => new Response(Uint8Array.from([0xFF, 0xD8, 0xFF])));
    execFile.mockImplementationOnce((_cmd, _args, _options, done) => done(null, { stdout: output }));
    const request = telegram({ platform, groupId, text: '.video https://x.com/user/status/123/photo/1' });
    request.sendMedia.mockImplementation(async ({ attachments }) => platform === 'Telegram'
        ? attachments.map(() => ({ message_id: 1 })) : { attachments: attachments.map(a => ({ filename: a.name })) });
    await handleSocialVideo(request);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.sendMedia.mock.calls.flatMap(([m]) => m.attachments.map(a => a.name))).toEqual([
        'social-photo-1.jpg', 'social-video-2.mp4', 'social-video-3.mp4', 'social-photo-4.jpg',
    ]);
    expect(downloadPostVideo.mock.calls.map(([url]) => url)).toEqual(['https://video.twimg.com/2.mp4', 'https://video.twimg.com/3.mp4']);
});

test('album review: accepts a TikTok /t/ share without its tracking query', () => {
    expect(findSocialVideoLink('.video https://www.tiktok.com/t/Zabc/?s=11')).toMatchObject({
        url: 'https://www.tiktok.com/t/Zabc/', extractor: String.raw`tiktok,vm\.tiktok`,
    });
});

test.each([['Telegram', -100_123], ['Discord', '456']])('album review: %s stops on a short receipt and keeps the command', async (platform, groupId) => {
    const request = instagramRequest(12, { platform, groupId });
    const receipt = Array.from({ length: 9 }, (_, i) => ({ filename: (i + 1) + '.jpg' }));
    request.sendMedia.mockResolvedValueOnce(platform === 'Telegram' ? receipt : { attachments: receipt });
    await handleSocialVideo(request);
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/已確認傳送 9 張相片（共 12 張相片）.*\n.*核對/));
    expect(refund).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
});

test('album review: Discord source-link.txt is excluded from the receipt count', async () => {
    const request = instagramRequest(2, { platform: 'Discord', groupId: '456' });
    request.sendMedia.mockResolvedValueOnce({ attachments: [{ filename: '1.jpg' }, { filename: 'source-link.txt' }] });
    await handleSocialVideo(request);
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('已確認傳送 1 張相片'));
});

test('warns when X exposes only a single fallback video without an attachment list', async () => {
    const url = 'https://x.com/author/status/123';
    const request = telegram({ text: '.video ' + url });
    await handleSocialVideo(request);
    const [{ batch }] = request.sendMedia.mock.calls[0];
    expect(formatSocialVideoSuccess('@Test', url, batch)).toBe(
        '@Test 已下載 1 段影片。X 未提供完整附件清單，請核對原帖有沒有其他相片或影片。\n' + url);
});

test('never falls back to downloading the entire post for an unidentified album clip', async () => {
    readPrimaryMedia.mockResolvedValue({ kind: 'album', items: [{ video: true, url: undefined }, { image: 'x' }] });
    const request = telegram({ text: '.video https://www.facebook.com/author/posts/123/' });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('完整'));
    expect(execFile).not.toHaveBeenCalled();
    expect(request.sendMedia).not.toHaveBeenCalled();
});

test('stops after a rejected second batch, reports confirmed items and retains the command and charge', async () => {
    const request = instagramRequest(20, { platform: 'Discord', groupId: '456' }, 3 * 1024 * 1024);
    request.sendMedia.mockResolvedValueOnce().mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    await handleSocialVideo(request);
    expect(request.sendMedia).toHaveBeenCalledTimes(2);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/已確認.*6.*20.*403/s));
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    await expect(stat(request.sendMedia.mock.calls[0][0].attachments[0].file)).rejects.toHaveProperty('code', 'ENOENT');
});

test('recognizes supported links, including Telegram text entities, and removes tracking query parameters', () => {
    expect(findSocialVideoLink('好好笑 <https://www.facebook.com/share/r/abc/?mibextid=test>')).toMatchObject({
        url: 'https://www.facebook.com/share/r/abc/',
        extractor: 'facebook.*',
        redirect: true,
    });
    expect(findSocialVideoLink(String.raw`.video https\://www\.threads.com/share/A1-bCd_Ef`)).toMatchObject({
        url: 'https://www.threads.com/share/A1-bCd_Ef', extractor: 'threads',
    });
    expect(findSocialVideoLink('Watch here', ['https://www.threads.com/share/abc?x=1'])).toMatchObject({
        url: 'https://www.threads.com/share/abc',
        extractor: 'threads',
    });
    expect(findSocialVideoLink('(https://x.com/user/status/123?s=1)')).toMatchObject({
        url: 'https://x.com/user/status/123',
        extractor: 'twitter.*',
    });
    const reel = 'https://www.facebook.com/share/r/abc/';
    expect(findSocialVideoLink(`.video [${reel}](${reel})`)?.url).toBe(reel);
    expect(findSocialVideoLink('https://www.facebook.com/watch/?v=123&tracking=1')?.url)
        .toBe('https://www.facebook.com/watch/?v=123');
    expect(findSocialVideoLink(String.raw`https://www.facebook.com/story.php?story_fbid=1607357098088246\&id=Philipslightinghongkong\&seo_visit=1`)?.url)
        .toBe('https://www.facebook.com/Philipslightinghongkong/posts/1607357098088246/');
});

test.each([
    ['https://x.com/user/status/123/photo/1?s=1', 'twitter.*'],
    ['https://www.reddit.com/r/aww/comments/abc/example/?share=1', 'reddit'],
    ['https://v.redd.it/example', 'reddit'],
    ['https://i.redd.it/example.jpg', 'reddit'],
])('recognizes a supported X or Reddit media link (%s)', (url, extractor) => {
    expect(findSocialVideoLink(url)).toMatchObject({ url: url.split('?')[0], extractor });
});

test.each([
    'https://reddit.com.evil.example/r/aww/comments/abc/example/',
    'https://v.redd.it/unknown/../../arbitrary/path',
    'https://i.redd.it/example.exe',
    'http://facebook.com/reel/123',
    'https://facebook.com.evil.example/reel/123',
    'https://www.facebook.com@evil.example/reel/123',
    'https://user@www.facebook.com/reel/123',
    'https://www.facebook.com:8080/reel/123',
    'https://www.facebook.com/l.php?u=https://example.com/',
    'https://www.facebook.com/groups/123/',
])('ignores a URL outside the supported routes (%s)', url => {
    expect(findSocialVideoLink(url)).toBeNull();
});

const youtubeWatch = 'https://www.youtube.com/watch?v=xG_8bHdj-ro';

test.each([
    youtubeWatch,
    String.raw`https\://www\.youtube.com/watch?v=xG_8bHdj-ro`,
    'https://m.youtube.com/watch?list=PLdemo&v=xG_8bHdj-ro&t=15',
    'https://youtu.be/xG_8bHdj-ro?si=demo',
    'https://www.youtube.com/shorts/xG_8bHdj-ro',
])('canonicalizes a single YouTube video in text and message entities: %s', url => {
    const expected = { url: youtubeWatch, extractor: 'youtube' };
    expect(findSocialVideoLink('.video ' + url)).toMatchObject(expected);
    expect(findSocialVideoLink('', [url])).toMatchObject(expected);
});

test.each([
    'https://www.youtube.com/playlist?list=PLdemo', 'https://www.youtube.com/@creator',
    'https://www.youtube.com/watch?v=invalid', 'https://youtu.be/xG_8bHdj-ro/other',
    'https://youtube.com.example.org/watch?v=xG_8bHdj-ro', 'http://youtu.be/xG_8bHdj-ro',
])('ignores unsupported YouTube routes: %s', url => {
    expect(findSocialVideoLink(url)).toBeNull();
});

test.each([['Telegram', -100_123], ['Discord', '456']])('%s sends one YouTube video only on explicit request', async (platform, groupId) => {
    process.env.SOCIAL_VIDEO_ENABLED = 'true';
    const request = telegram({ platform, groupId, text: youtubeWatch, deleteCommand: jest.fn() });
    await handleSocialVideo(request);
    expect(execFile).not.toHaveBeenCalled();
    request.text = '.video';
    request.getRepliedMessage = async () => ({ text: youtubeWatch });
    await handleSocialVideo(request);
    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: videoAttachment, url: youtubeWatch });
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    const args = execFile.mock.calls.find(([command]) => command === 'yt-dlp')[1];
    expect(args[args.indexOf('--use-extractors') + 1]).toBe('youtube');
    expect(args).toContain('--no-playlist');
    expect(args[args.indexOf('--js-runtimes') + 1]).toBe('node:' + process.execPath);
    expect(args.at(-1)).toBe(youtubeWatch);
});

test('requires an enabled group and a VIP match before using the downloader', async () => {
    const disabledGroup = telegram({ groupId: -100_999 });
    await handleSocialVideo(disabledGroup);
    expect(disabledGroup.sendText).toHaveBeenCalledWith(expect.stringContaining('群組尚未啟用'));
    expect(reserveVideoQuota).not.toHaveBeenCalled();
    viplevelCheckGroup.mockResolvedValue(0);
    viplevelCheckUser.mockResolvedValue(0);
    await handleSocialVideo(telegram());
    expect(viplevelCheckGroup).toHaveBeenCalledWith('-100123', 'Telegram');
    expect(execFile).not.toHaveBeenCalled();
});

test('a Discord guild command explains why the DM flag alone does not enable it', async () => {
    process.env.SOCIAL_VIDEO_DM_ENABLED = 'true';
    const request = telegram({
        platform: 'Discord', groupId: '999', text: '.video https://www.facebook.com/share/r/19mRFFe9Ha/?mibextid=wwXIfr',
    });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('群組尚未啟用'));
    expect(execFile).not.toHaveBeenCalled();
});

test('the main flag enables an explicit video request in any VIP guild', async () => {
    process.env.SOCIAL_VIDEO_ENABLED = 'true';
    delete process.env.SOCIAL_VIDEO_DISCORD_GUILD_IDS;
    const request = telegram({ platform: 'Discord', groupId: '999' });
    await handleSocialVideo(request);
    expect(viplevelCheckGroup).toHaveBeenCalledWith('999', 'Discord');
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test('the main flag enables Threads in DMs even when legacy switches are off', async () => {
    process.env.SOCIAL_VIDEO_ENABLED = 'true';
    process.env.SOCIAL_VIDEO_THREADS_ENABLED = 'false';
    const image = 'https://scontent.cdninstagram.com/photo.jpg';
    readPrimaryMedia.mockResolvedValue({ kind: 'images', urls: [image] });
    downloadPostImages.mockResolvedValue([{ file: 'photo.jpg' }]);
    const request = telegram({ groupId: null, text: '.video https://www.threads.com/share/abc' });
    await handleSocialVideo(request);
    expect(viplevelCheckUser).toHaveBeenCalledWith('123', 'Telegram');
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test.each([['Telegram', -100_123], ['Discord', '456']])('%s explains an unavailable Threads share in a video command', async (platform, groupId) => {
    process.env.SOCIAL_VIDEO_ENABLED = 'true';
    readPrimaryMedia.mockResolvedValue({ kind: 'unavailable' });
    const request = telegram({ platform, groupId, text: '.video https://www.threads.com/share/testShare' });

    await handleSocialVideo(request);

    expect(readPrimaryMedia).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(request.sendText).toHaveBeenCalledTimes(1);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('已讀取貼文頁面'));
    expect(refund).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
});

test.each([
    [{ kind: 'audienceRestricted' }, /Threads 限制了這則貼文的觀看對象/],
    [{ kind: 'video' }, /包含影片.*沒有提供.*下載連結/],
])('reports the Threads page diagnosis and refunds the request', async (primary, expected) => {
    process.env.SOCIAL_VIDEO_ENABLED = 'true';
    readPrimaryMedia.mockResolvedValue(primary);
    const request = telegram({ text: '.video https://www.threads.com/share/_nagVul9S' });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(expected));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
});

test.each([['Telegram', -100_123], ['Telegram', null], ['Discord', '456'], ['Discord', null]])(
    'plain links in %s chat %s never start a video request',
    async (platform, groupId) => {
        process.env.SOCIAL_VIDEO_ENABLED = 'true';
        const url = 'https://www.threads.com/share/testShare';
        const getRepliedMessage = jest.fn().mockReturnValue({ text: url });
        const request = telegram({ platform, groupId, text: url, getRepliedMessage, deleteCommand: jest.fn() });

        await handleSocialVideo(request);
        await handleSocialVideo({ ...request, text: 'see this', urls: [url] });

        expect(viplevelCheckGroup).not.toHaveBeenCalled();
        expect(viplevelCheckUser).not.toHaveBeenCalled();
        expect(getRepliedMessage).not.toHaveBeenCalled();
        expect(acquireVideoLease).not.toHaveBeenCalled();
        expect(reserveVideoQuota).not.toHaveBeenCalled();
        expect(readPrimaryMedia).not.toHaveBeenCalled();
        expect(request.sendMedia).not.toHaveBeenCalled();
        expect(request.sendText).not.toHaveBeenCalled();
        expect(request.deleteCommand).not.toHaveBeenCalled();
    },
);

test('an explicit false master flag disables legacy entry points', async () => {
    process.env.SOCIAL_VIDEO_ENABLED = 'false';
    process.env.SOCIAL_VIDEO_GROUP_COMMAND_ENABLED = 'true';
    const request = telegram({ text: '.video https://www.facebook.com/reel/123' });
    await handleSocialVideo(request);
    expect(viplevelCheckGroup).not.toHaveBeenCalled();
    expect(request.sendText).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
});

test('a bare Discord .video reply resolves the Facebook link from the original message', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: '/reel/789/' } }),
    );
    const getRepliedMessage = jest.fn().mockResolvedValue({
        text: 'Look at this https://www.facebook.com/share/r/19mRFFe9Ha/?mibextid=wwXIfr',
    });
    const request = telegram({ platform: 'Discord', groupId: '456', text: '.video', getRepliedMessage });
    await handleSocialVideo(request);
    expect(getRepliedMessage).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls[0][1].at(-1)).toBe('https://www.facebook.com/reel/789/');
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test.each([
    ['Telegram', -100_123, '.video '],
    ['Discord', '456', '.video '],
    ['Telegram', -100_123, '.video'],
    ['Discord', '456', '.video'],
])('%s in %s deletes a successful explicit command only after upload (%s)', async (platform, groupId, command) => {
    const url = 'https://www.instagram.com/reel/DdYZybhJ9s6/';
    const started = Promise.withResolvers();
    const upload = Promise.withResolvers();
    const text = command.endsWith(' ') ? command + url + '?stkn=tracking' : command;
    const request = telegram({
        platform, groupId, text,
        getRepliedMessage: jest.fn().mockResolvedValue({ text: url + '?stkn=tracking' }),
        sendMedia: jest.fn(() => { started.resolve(); return upload.promise; }),
        deleteCommand: jest.fn(),
    });
    const task = handleSocialVideo(request);
    try {
        await Promise.race([started.promise, task]);
        expect(request.sendMedia).toHaveBeenCalledTimes(1);
        expect(request.deleteCommand).not.toHaveBeenCalled();
    } finally {
        upload.resolve();
        await task;
    }
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: videoAttachment, url });
    expect(request.sendText).not.toHaveBeenCalled();
});

test.each([['Telegram', -100_123], ['Discord', '456']])('%s preserves a command when the upload fails', async (platform, groupId) => {
    const request = telegram({ platform, groupId, text: '.video https://www.facebook.com/reel/123', deleteCommand: jest.fn() });
    request.sendMedia.mockRejectedValue(Object.assign(new Error('Permission denied'), { status: 403 }));
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith('聊天平台拒絕上傳（HTTP 403）。請檢查 Bot 有冇傳送附件嘅權限。');
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledWith({ keepUpload: false });
});

test('a rejected command deletion keeps the delivered media and the charged quota', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const request = telegram({
        platform: 'Discord', groupId: '456', text: '.video https://www.facebook.com/reel/123',
        deleteCommand: jest.fn().mockRejectedValue(Object.assign(new Error('Missing permission'), { status: 403 })),
    });
    await handleSocialVideo(request);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
});

test.each([
    ['Discord', '456', () => new VideoAttachmentReadError('File missing')],
    ['Telegram', -100_123, file => Object.assign(new Error('File missing'), { code: 'ENOENT', syscall: 'open', path: file })],
])('%s refunds a local attachment read failure and keeps the command', async (platform, groupId, fileError) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const request = telegram({
        platform, groupId, text: '.video https://www.facebook.com/reel/123', deleteCommand: jest.fn(),
    });
    request.sendMedia.mockImplementation(async ({ attachments: [{ file }] }) => {
        throw fileError(file);
    });
    await handleSocialVideo(request);
    expect(refund).toHaveBeenCalledWith({ keepUpload: false });
    expect(request.sendText).toHaveBeenCalledWith('伺服器未能讀取已處理的媒體檔案，請稍後再試。');
    expect(request.deleteCommand).not.toHaveBeenCalled();
});

test('an addressed Telegram reply can use a hidden link from the original caption', async () => {
    const request = telegram({
        text: '/video@HKTRPGBot ', commandBotName: 'HKTRPGBot',
        getRepliedMessage: jest.fn().mockResolvedValue({
            text: 'Watch the clip', urls: ['https://www.facebook.com/reel/456/'],
        }),
    });
    await handleSocialVideo(request);
    expect(execFile.mock.calls[0][1].at(-1)).toBe('https://www.facebook.com/reel/456/');
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test.each([
    ['same-chat reply', { reply_to_message: { text: 'https://www.facebook.com/reel/456/' } }],
    ['quoted text without a full reply', { quote: { text: 'https://www.facebook.com/reel/456/' } }],
    ['preview URL in the original', { reply_to_message: {
        text: 'Tap the preview',
        link_preview_options: { url: 'https://www.facebook.com/reel/456/' },
    } }],
    ['external preview URL', { external_reply: { link_preview_options: { url: 'https://www.facebook.com/reel/456/' } } }],
    ['original caption before quote', {
        reply_to_message: { caption: 'Tap to watch', caption_entities: [{ type: 'text_link', url: 'https://www.facebook.com/reel/456/' }] },
        quote: { text: 'https://www.facebook.com/reel/789/' },
    }],
])('the Telegram adapter resolves a bare reply using %s', async (_kind, fields) => {
    const message = { text: '.video', ...fields };
    const request = telegram({ ...socialVideoInput(message), getRepliedMessage: telegramVideoReply(message) });

    await handleSocialVideo(request);

    expect(execFile.mock.calls[0][1].at(-1)).toBe('https://www.facebook.com/reel/456/');
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test.each([['text', 'entities'], ['caption', 'caption_entities']])(
    'reads the exact Telegram URL entity from a replied %s even when other characters touch it',
    async (bodyField, entitiesField) => {
        const prefix = '🎲 ';
        const url = 'https://www.facebook.com/reel/456/';
        const message = {
            text: '.video',
            reply_to_message: {
                [bodyField]: prefix + url + '\u200B附註',
                [entitiesField]: [{ type: 'url', offset: prefix.length, length: url.length }],
            },
        };
        const request = telegram({ ...socialVideoInput(message), getRepliedMessage: telegramVideoReply(message) });

        await handleSocialVideo(request);

        expect(request.sendMedia).toHaveBeenCalledTimes(1);
        expect(execFile.mock.calls[0][1].at(-1)).toBe(url);
    },
);

test.each([['Telegram', -100_123], ['Discord', '456']])('%s downloads a shared link only after a .video reply', async (platform, groupId) => {
    const original = telegram({ platform, groupId, text: facebookReel, deleteCommand: jest.fn() });
    const request = telegram({
        platform, groupId, text: '.video', deleteCommand: jest.fn().mockResolvedValue(),
        getRepliedMessage: jest.fn().mockResolvedValue({ text: original.text }),
    });

    await handleSocialVideo(original);
    expect(reserveVideoQuota).not.toHaveBeenCalled();
    expect(original.sendMedia).not.toHaveBeenCalled();
    await handleSocialVideo(request);

    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: videoAttachment, url: facebookReel });
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(original.deleteCommand).not.toHaveBeenCalled();
});

test('a bare Telegram /video from the menu prompts for a link without using quota', async () => {
    const promptForLink = jest.fn().mockResolvedValue();
    const request = telegram({ text: '/video@HKTRPGBot', commandBotName: 'HKTRPGBot', promptForLink });

    await handleSocialVideo(request);

    expect(promptForLink).toHaveBeenCalledTimes(1);
    expect(reserveVideoQuota).not.toHaveBeenCalled();
    expect(request.sendText).not.toHaveBeenCalled();
});

test('a reply to a Telegram /video prompt uses the command delivery for the supplied link', async () => {
    const request = telegram({ text: facebookReel, linkPromptReply: true, promptForLink: jest.fn(), deleteCommand: jest.fn() });

    await handleSocialVideo(request);

    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: videoAttachment, url: facebookReel });
    expect(request.promptForLink).not.toHaveBeenCalled();
    expect(request.deleteCommand).not.toHaveBeenCalled();
});

test.each([['Telegram', -100_123], ['Discord', '456']])('%s gives the same guidance for a bare command without a reply', async (platform, groupId) => {
    const request = telegram({ platform, groupId, text: '.video' });
    await handleSocialVideo(request);

    expect(request.sendText).toHaveBeenCalledWith(
        '請在 .video 後貼上支援的公開貼文連結，或用 .video 回覆含有連結的訊息。'
    );
    expect(reserveVideoQuota).not.toHaveBeenCalled();
});

test('Telegram metadata without a supported URL prompts for the full link without reserving quota', async () => {
    const request = telegram({ text: '.video', getRepliedMessage: telegramVideoReply({ external_reply: {} }) });
    await handleSocialVideo(request);

    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('.video <完整連結>'));
    expect(acquireVideoLease).not.toHaveBeenCalled();
    expect(reserveVideoQuota).not.toHaveBeenCalled();
});

test.each(['.video \u200B', '.video\u200B'])('a Telegram .video reply ignores invisible trailing characters (%s)', async text => {
    const getRepliedMessage = jest.fn().mockResolvedValue({ text: 'https://www.facebook.com/reel/456/' });
    const request = telegram({ text, getRepliedMessage });
    await handleSocialVideo(request);
    expect(getRepliedMessage).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(request.sendText).not.toHaveBeenCalled();
});

test('a link in the command wins and a regular reply does not fetch the referenced message', async () => {
    const getRepliedMessage = jest.fn();
    await handleSocialVideo(telegram({ text: 'nice clip', getRepliedMessage }));
    const request = telegram({ text: '.video https://www.facebook.com/reel/789/', getRepliedMessage });
    await handleSocialVideo(request);
    expect(getRepliedMessage).not.toHaveBeenCalled();
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test.each([undefined, { text: 'No links here' }])('an unavailable reply link costs no quota', async original => {
    const request = telegram({ text: '.video', getRepliedMessage: jest.fn().mockResolvedValue(original) });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('原訊息'));
    expect(acquireVideoLease).not.toHaveBeenCalled();
    expect(reserveVideoQuota).not.toHaveBeenCalled();
});

test('a failed Discord reference lookup gives the reply error without reserving quota', async () => {
    const request = telegram({
        platform: 'Discord', groupId: '456', text: '.video',
        getRepliedMessage: jest.fn().mockRejectedValue(new Error('Unknown message')),
    });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('原訊息'));
    expect(acquireVideoLease).not.toHaveBeenCalled();
});

test.each([
    ['Telegram', -100_123],
    ['Telegram', -100_999],
    ['Telegram', null],
    ['Discord', '456'],
    ['Discord', '999'],
    ['Discord', null],
])('%s silently ignores video commands without VIP access in chat %s', async (platform, groupId) => {
    viplevelCheckGroup.mockResolvedValue(0);
    viplevelCheckUser.mockResolvedValue(0);
    const getRepliedMessage = jest.fn();
    const promptForLink = jest.fn();
    const deleteCommand = jest.fn();
    const request = telegram({ platform, groupId, promptForLink, deleteCommand });
    const messages = ['.video', '.video https://www.facebook.com/reel/123'];
    if (platform === 'Telegram') messages.push('/video');

    for (const text of messages) await handleSocialVideo({ ...request, text });
    await handleSocialVideo({ ...request, text: '.video', getRepliedMessage });

    expect(viplevelCheckUser).toHaveBeenCalled();
    expect(getRepliedMessage).not.toHaveBeenCalled();
    expect(promptForLink).not.toHaveBeenCalled();
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(deleteCommand).not.toHaveBeenCalled();
    expect(reserveVideoQuota).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
});

test('a failed VIP lookup keeps the video command silent', async () => {
    viplevelCheckUser.mockRejectedValue(new Error('Database unavailable'));
    const request = telegram({ groupId: null, text: '/video', promptForLink: jest.fn() });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await handleSocialVideo(request);

    expect(warn).toHaveBeenCalledWith('[Social video] request failed', expect.objectContaining({ stage: 'eligibility' }));
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.promptForLink).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
});

test.each(['Telegram', 'Discord'])('personal VIP can use an enabled %s DM', async platform => {
    const request = telegram({ platform, groupId: null, userId: 123 });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith('此 bot 尚未啟用私訊影片功能。');
    expect(reserveVideoQuota).not.toHaveBeenCalled();

    process.env.SOCIAL_VIDEO_DM_ENABLED = 'true';
    viplevelCheckUser.mockResolvedValueOnce(0);
    await handleSocialVideo(request);
    expect(execFile).not.toHaveBeenCalled();

    await handleSocialVideo(request);
    expect(viplevelCheckUser).toHaveBeenLastCalledWith('123', platform);
    expect(viplevelCheckGroup).not.toHaveBeenCalled();
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test('consumes group quota first even when the sender is a personal VIP', async () => {
    await handleSocialVideo(telegram());
    expect(reserveVideoQuota).toHaveBeenCalledWith(expect.anything(), {
        platform: 'Telegram', scope: 'group', id: '-100123', userId: '123',
    });
    expect(viplevelCheckUser).not.toHaveBeenCalled();
});

test('a personal VIP uses personal quota and receives the file in a non-VIP group', async () => {
    process.env.SOCIAL_VIDEO_GROUP_COMMAND_ENABLED = 'true';
    viplevelCheckGroup.mockResolvedValue(0);
    const request = telegram({
        groupId: -100_999,
        commandBotName: 'HKTRPGBot',
        text: '/video@HKTRPGBot https://www.facebook.com/reel/123',
    });
    await handleSocialVideo({ ...request, commandBotName: 'OtherBot' });
    expect(viplevelCheckUser).not.toHaveBeenCalled();
    await handleSocialVideo(request);
    expect(reserveVideoQuota).toHaveBeenCalledWith(expect.anything(), {
        platform: 'Telegram', scope: 'user', id: '123', userId: '123',
    });
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test.each([
    [17_001, '影片請求太頻繁，請等 18 秒再試。'],
    [1, '影片請求太頻繁，請等 1 秒再試。'],
    [0, '影片請求的冷卻時間已結束，可以再試。'],
])('reports the cooldown with %d ms remaining at reply time', async (remainingMs, message) => {
    const now = Date.parse('2026-11-25T15:00:00Z');
    jest.spyOn(Date, 'now').mockReturnValue(now);
    reserveVideoQuota.mockResolvedValue({ reason: 'cooldown', retryAt: now + remainingMs });

    const request = telegram({ platform: 'Discord', groupId: '456', text: '.video https://www.facebook.com/reel/123' });
    await handleSocialVideo(request);

    expect(request.sendText).toHaveBeenCalledWith(message);
    expect(execFile).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
});

test.each([[1, 3], [2, 6], [3, 9], [4, 12], [7, 12]])(
    'queues %d group-VIP requests with capacity %d and processes them in arrival order',
    async (level, limit) => {
        viplevelCheckGroup.mockResolvedValue(level);
        const firstStarted = Promise.withResolvers();
        const continueFirst = Promise.withResolvers();
        const order = [];
        const text = '.video https://www.facebook.com/reel/123';
        const first = telegram({ text });
        first.sendMedia.mockImplementation(async () => {
            firstStarted.resolve();
            await continueFirst.promise;
            order.push(0);
        });
        const firstTask = handleSocialVideo(first);
        const tasks = [firstTask];
        try {
            await firstStarted.promise;
            for (let index = 1; index <= limit; index++) {
                const next = telegram({ text, userId: 123 + index });
                const queued = Promise.withResolvers();
                next.sendText.mockImplementation(async message => queued.resolve(message));
                next.sendMedia.mockImplementation(async () => { order.push(index); });
                tasks.push(handleSocialVideo(next));
                await expect(queued.promise).resolves.toContain('已加入影片隊列');
                expect(next.sendMedia).not.toHaveBeenCalled();
            }
            const overflow = telegram({ text, userId: 1000 });
            await handleSocialVideo(overflow);
            expect(overflow.sendText).toHaveBeenCalledWith(expect.stringContaining('最多可以等候 ' + limit));
            expect(overflow.sendMedia).not.toHaveBeenCalled();
        } finally {
            continueFirst.resolve();
            await Promise.all(tasks);
        }
        expect(order).toEqual(Array.from({ length: limit + 1 }, (_, index) => index));
    },
);

test('personal VIP uses one waiting limit across private chats and non-VIP groups', async () => {
    process.env.SOCIAL_VIDEO_ENABLED = 'true';
    viplevelCheckGroup.mockResolvedValue(0);
    viplevelCheckUser.mockResolvedValue(1);
    const text = '.video https://www.facebook.com/reel/123';
    const started = Promise.withResolvers();
    const unblock = Promise.withResolvers();
    const first = telegram({ text, groupId: null });
    first.sendMedia.mockImplementation(async () => {
        started.resolve();
        await unblock.promise;
    });
    const running = [handleSocialVideo(first)];
    try {
        await started.promise;
        for (const groupId of [-100_123, null, -100_456]) {
            const waiting = Promise.withResolvers();
            const request = telegram({ text, groupId });
            request.sendText.mockImplementation(async message => waiting.resolve(message));
            running.push(handleSocialVideo(request));
            await expect(waiting.promise).resolves.toContain('已加入影片隊列');
        }
        const overflow = telegram({ text, groupId: -100_789 });
        await handleSocialVideo(overflow);
        expect(overflow.sendText).toHaveBeenCalledWith(expect.stringContaining('最多可以等候 3'));
    } finally {
        unblock.resolve();
        await Promise.all(running);
    }
    expect(reserveVideoQuota).toHaveBeenCalledTimes(4);
    for (const [, recipient] of reserveVideoQuota.mock.calls) {
        expect(recipient).toMatchObject({ scope: 'user', id: '123', userId: '123' });
    }
});

test('a Telegram .video waits through a successful cooldown without sending a rate-limit error', async () => {
    reserveVideoQuota.mockResolvedValueOnce({ reason: 'cooldown', retryAt: Date.now() + 1 });
    const request = telegram({ text: '.video https://www.facebook.com/reel/123' });

    await handleSocialVideo(request);

    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('已加入影片隊列'));
    expect(request.sendText.mock.calls.every(([message]) => !message.includes('太頻繁'))).toBe(true);
    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: videoAttachment, url: 'https://www.facebook.com/reel/123' });
    expect(release).toHaveBeenCalledTimes(2);
});

test('an uncertain Telegram upload failure restores cooldown without returning the upload allowance', async () => {
    const request = telegram({ text: '.video https://www.facebook.com/reel/123' });
    request.sendMedia.mockRejectedValue(new Error('connection failed'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    await handleSocialVideo(request);

    expect(refund).toHaveBeenCalledWith({ keepUpload: true });
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('上傳失敗'));
});

test('reports a group quota limit without downloading or falling back to personal quota', async () => {
    reserveVideoQuota.mockResolvedValue({ reason: 'quota' });
    const request = telegram({ text: '.video https://www.facebook.com/reel/123' });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('額度'));
    expect(viplevelCheckUser).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
});

test('does not download when the shared slot is occupied or when the scratch filesystem is on disk', async () => {
    acquireVideoLease.mockResolvedValueOnce(null);
    const request = telegram({ platform: 'Discord', groupId: '456' });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('另一段影片'));
    statfs.mockResolvedValueOnce({ type: 1, blocks: 16_384, bavail: 16_384, bsize: 4096 });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenLastCalledWith(expect.stringContaining('暫存位置不可用'));
    expect(execFile).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
});

test('resolves a Facebook share to a Reel, uploads the file, then cleans up', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(null, { status: 302, headers: { Location: '/reel/123/?tracking=1' } }),
    );
    const request = telegram({ text: '.video https://www.facebook.com/share/r/abc/' });
    request.sendMedia.mockImplementation(async ({ attachments: [{ file }] }) => {
        const details = await stat(file);
        expect(details.isFile()).toBe(true);
    });
    await handleSocialVideo(request);
    expect(fetcher).toHaveBeenCalledWith('https://www.facebook.com/share/r/abc/', expect.objectContaining({ redirect: 'manual' }));
    expect(execFile.mock.calls[0][1].at(-1)).toBe('https://www.facebook.com/reel/123/');
    expect(execFile.mock.calls[0][1]).toContain(String(30 * 1024 * 1024));
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    await expect(stat(request.sendMedia.mock.calls[0][0].attachments[0].file)).rejects.toMatchObject({ code: 'ENOENT' });
});

test.each(['Telegram', 'Discord'])('retries a skipped Facebook HD share with SD once on %s', async platform => {
    const share = 'https://www.facebook.com/share/v/abc/';
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, {
        status: 302, headers: { location: '/reel/123/?share_url=ref' },
    }));
    sourceFormats = ['sd', 'hd'].map(format_id => ({ format_id, ext: 'mp4', protocol: 'https' }));
    videoDuration = 179.48;
    execFile.mockImplementationOnce(execFile.getMockImplementation())
        .mockImplementationOnce((_cmd, _args, _opts, done) => done(null, { stdout: 'File is larger than max-filesize' }));
    const request = telegram({ platform, groupId: platform === 'Telegram' ? -100_123 : '456', text: '.video ' + share + '?mibextid=abc' });
    await handleSocialVideo(request);
    const downloads = execFile.mock.calls.filter(([, args]) => args.includes('--load-info-json')).map(([, args]) => args);
    expect(downloads).toHaveLength(2);
    const [first, retry] = downloads;
    expect(retry[retry.indexOf('--load-info-json') + 1]).toBe(first[first.indexOf('--load-info-json') + 1]);
    expect(retry[retry.indexOf('--format') + 1]).toContain("[format_id='sd']");
    expect(retry[retry.indexOf('--max-filesize') + 1]).toBe(String(30 * 1024 * 1024));
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: videoAttachment, url: share });
    expect(refund).not.toHaveBeenCalled();
});

test('stops after one skipped Facebook SD retry and refunds the single reservation', async () => {
    sourceFormats = ['sd', 'hd'].map(format_id => ({ format_id, ext: 'mp4', protocol: 'https' }));
    const skip = (_cmd, _args, _opts, done) => done(null, { stdout: 'File is larger than max-filesize' });
    execFile.mockImplementationOnce(execFile.getMockImplementation())
        .mockImplementationOnce(skip).mockImplementationOnce(skip);
    const request = telegram();
    await handleSocialVideo(request);
    expect(execFile.mock.calls.filter(([, args]) => args.includes('--load-info-json'))).toHaveLength(2);
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('30 MiB'));
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledTimes(1);
});

test('does not request SD when the first Facebook download succeeds', async () => {
    sourceFormats = ['sd', 'hd'].map(format_id => ({ format_id, ext: 'mp4', protocol: 'https' }));
    const request = telegram();
    await handleSocialVideo(request);
    expect(execFile.mock.calls.filter(([, args]) => args.includes('--load-info-json'))).toHaveLength(1);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test('rejects a Facebook redirect to a different host before fetching it', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(null, { status: 302, headers: { Location: 'https://example.org/reel/123/' } }),
    );
    const request = telegram({ text: '.video https://www.facebook.com/share/r/abc/' });
    await handleSocialVideo(request);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(execFile).not.toHaveBeenCalled();
    expect(request.sendText).toHaveBeenCalledTimes(1);
});

test('follows a Facebook video share through story.php and a localized video slug', async () => {
    const story = '/story.php?story_fbid=123&id=456&tracking=abc';
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: story } }))
        .mockResolvedValueOnce(new Response(null, {
            status: 302, headers: { location: '/page/videos/%E8%B2%93/789/' },
        }));
    const request = telegram({ text: '.video https://www.facebook.com/share/v/abc/' });
    await handleSocialVideo(request);
    expect(fetcher).toHaveBeenNthCalledWith(2, `https://www.facebook.com${story}`, expect.anything());
    expect(execFile.mock.calls[0][1].at(-1)).toBe('https://www.facebook.com/watch/?v=789');
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test.each([
    ['/share/v/19sWN9xGhY/', '100063738685814', '1867816297994985', '1867816297994985'],
    ['/share/r/14xF9qxShWq/', '100064545168586', '1561296706031820', '28984817944543438'],
    ['/share/p/post-token/', '456', '123', '789'],
    ['/share/new-kind/reel-token_123', '456', '123', '789'],
])('resolves a Facebook %s link through the public post when story.php redirects to login', async (sharePath, ownerId, postId, videoId) => {
    const origin = 'https://www.facebook.com';
    const share = origin + sharePath;
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: {
            location: '/story.php?story_fbid=' + postId + '&id=' + ownerId,
        } }))
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/login/?next=private' } }))
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: {
            location: '/page/videos/%E7%89%87%E5%90%8D/' + videoId + '/',
        } }));
    const request = telegram({ text: '.video ' + share + '?mibextid=wwXIfr' });

    await handleSocialVideo(request);

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher).toHaveBeenNthCalledWith(3, origin + '/' + ownerId + '/posts/' + postId + '/', expect.anything());
    expect(execFile.mock.calls[0][1].at(-1)).toBe(origin + '/watch/?v=' + videoId);
    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: videoAttachment, url: share });
});

test('an unrecognized Facebook share kind still rejects a redirect to another host', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(null, { status: 302, headers: { location: 'https://example.org/reel/123/' } }),
    );
    const request = telegram({ text: '.video https://www.facebook.com/share/new-kind/token/' });

    await handleSocialVideo(request);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(execFile).not.toHaveBeenCalled();
    expect(request.sendMedia).not.toHaveBeenCalled();
});

test('a Facebook share cannot download when its canonical post also requires login', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: {
            location: '/story.php?story_fbid=123&id=456',
        } }))
        .mockResolvedValue(new Response(null, { status: 302, headers: { location: '/login/?next=private' } }));
    const request = telegram({ text: '.video https://www.facebook.com/share/new-kind/token/' });

    await handleSocialVideo(request);

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher).toHaveBeenNthCalledWith(3, 'https://www.facebook.com/456/posts/123/', expect.anything());
    expect(execFile).not.toHaveBeenCalled();
    expect(request.sendMedia).not.toHaveBeenCalled();
});

test('recognizes the Facebook share destination and explains when no public media is available', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const share = 'https://www.facebook.com/share/v/1ADLWc2iL6/';
    const destination = 'https://www.facebook.com/groups/186681421389918/permalink/29661220580175945/';
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: destination + '?rdid=share' } }),
    );
    readPrimaryMedia.mockResolvedValue({ kind: 'unavailable' });
    const request = telegram({ text: '.video ' + share + '?mibextid=wwXIfr' });

    await handleSocialVideo(request);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(readPrimaryMedia).toHaveBeenCalledWith(expect.objectContaining({ url: destination }), expect.any(Number));
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('未向未登入的訪客提供影片或圖片'));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
});

test.each([['Telegram', -100_123], ['Discord', '456']])('%s uploads the photo and both videos in one post', async (platform, groupId) => {
    const image = 'https://scontent.cdninstagram.com/cover.jpg';
    const first = 'https://scontent.cdninstagram.com/clip1.mp4';
    const second = 'https://scontent.cdninstagram.com/clip2.mp4';
    process.env.SOCIAL_VIDEO_THREADS_ENABLED = 'true';
    readPrimaryMedia.mockResolvedValue({ kind: 'album', items: [
        { video: true, url: first }, { image }, { video: true, url: second },
    ] });
    downloadPostVideo.mockImplementation((_url, file) => writeFile(file, 'clip'));
    downloadPostImages.mockImplementation(async (_urls, directory) => {
        const file = join(directory, 'photo.jpg');
        await writeFile(file, 'photo');
        return [{ file, name: 'photo.jpg', contentType: 'image/jpeg' }];
    });
    const request = telegram({
        platform, groupId, text: '.video https://www.threads.com/share/GojqrMvE_', deleteCommand: jest.fn(),
    });
    request.sendMedia.mockImplementation(async ({ attachments }) => {
        expect(attachments.map(attachment => attachment.name)).toEqual(['social-video-1.mp4', 'photo.jpg', 'social-video-3.mp4']);
        for (const { file } of attachments) {
            const details = await stat(file);
            expect(details.isFile()).toBe(true);
        }
    });

    await handleSocialVideo(request);

    expect(downloadPostVideo.mock.calls.map(([url]) => url)).toEqual([first, second]);
    expect(request.sendText).not.toHaveBeenCalled();
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
});

test('uses the finished video pixel aspect ratio and orientation for Telegram dimensions', async () => {
    outputVideoMetadata = {
        width: 320, height: 240, sample_aspect_ratio: '3:2', side_data_list: [{}, { rotation: -90 }],
    };
    const request = telegram();
    await handleSocialVideo(request);

    const [, probeOptions] = execFile.mock.calls.findLast(([command]) => command === 'ffprobe');
    expect(probeOptions[probeOptions.indexOf('-show_entries') + 1]).toContain('sample_aspect_ratio:stream_side_data=rotation');
    expect(request.sendMedia).toHaveBeenCalledWith({
        attachments: [expect.objectContaining({ dimensions: { width: 240, height: 480 } })],
        url: facebookReel,
    });
});

test.each([
    ['Telegram', -100_123, 20 * 60, 30], ['Discord', '456', 30 * 60, 20],
])('sends a complete long clip on %s using stream copy', async (platform, groupId, duration, limitMiB) => {
    videoDuration = duration;
    sourceBytes = limitMiB * 1024 * 1024 - 1024;
    const request = telegram({ platform, groupId });
    await handleSocialVideo(request);
    const download = execFile.mock.calls.find(([tool, args]) => tool === 'yt-dlp' && args.includes('--load-info-json'))[1];
    expect(download[download.indexOf('--match-filter') + 1]).toContain('1800');
    const firstChoice = download[download.indexOf('--format') + 1].split('/')[0];
    expect(firstChoice).toContain('[filesize<=' + limitMiB * 1024 * 1024 + ']');
    const mux = execFile.mock.calls.find(([tool]) => tool === 'ffmpeg')[1];
    expect(mux[mux.indexOf('-c') + 1]).toBe('copy');
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(refund).not.toHaveBeenCalled();
});

test.each([['v8', 'a1'], ['133', '140']])('selects compatible tracks %s and %s within the combined Discord budget', async (videoId, audioId) => {
    const mib = 1024 * 1024;
    sourceFormats = [
        { format_id: audioId, ext: 'm4a', acodec: 'mp4a', vcodec: 'none', filesize: mib },
        { format_id: videoId, ext: 'mp4', acodec: 'none', vcodec: 'avc1', filesize_approx: 8 * mib },
        { format_id: 'v19', ext: 'mp4', acodec: 'none', vcodec: 'avc1', filesize: 19.5 * mib },
        { format_id: 'both', ext: 'mp4', acodec: 'mp4a', vcodec: 'avc1', filesize: 24 * mib },
    ].map(f => ({ ...f, protocol: 'https' }));
    videoDuration = 900;
    const request = telegram({ platform: 'Discord', groupId: '456' });
    await handleSocialVideo(request);
    const args = execFile.mock.calls.find(([, a]) => a.includes('--load-info-json'))[1];
    const choices = args[args.indexOf('--format') + 1].split('/');
    expect(choices[2]).toBe(`bv[format_id='${videoId}']+ba[format_id='${audioId}']`);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test('allows space for MP4 muxing when selecting YouTube audio for Discord', async () => {
    sourceFormats = [
        { format_id: '139', ext: 'm4a', acodec: 'mp4a', vcodec: 'none', filesize: 3_878_227 },
        { format_id: '140', ext: 'm4a', acodec: 'mp4a', vcodec: 'none', filesize: 10_290_272 },
        { format_id: '133', ext: 'mp4', acodec: 'none', vcodec: 'avc1', filesize: 10_499_934 },
    ].map(f => ({ ...f, protocol: 'https' }));
    const request = telegram({ platform: 'Discord', groupId: '456', text: '.video ' + youtubeWatch });
    await handleSocialVideo(request);
    const args = execFile.mock.calls.find(([, a]) => a.includes('--load-info-json'))[1];
    expect(args[args.indexOf('--format') + 1].split('/')[2]).toBe("bv[format_id='133']+ba[format_id='139']");
});

test('compresses a short clip that exceeds the Discord cap and refunds a rejected upload', async () => {
    sourceBytes = 21 * 1024 * 1024;
    const request = telegram({ platform: 'Discord', groupId: '456', text: '.video https://www.facebook.com/reel/123' });
    request.sendMedia.mockRejectedValue(Object.assign(new Error('Upload failed'), { status: 403 }));
    await handleSocialVideo(request);
    const encoding = execFile.mock.calls.find(([, args]) => args.includes('libx264'));
    expect(encoding?.[1]).toContain(String(20 * 1024 * 1024));
    expect(encoding?.[2].timeout).toBe(30_000);
    expect(request.sendText).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledTimes(1);
    await expect(stat(request.sendMedia.mock.calls[0][0].attachments[0].file)).rejects.toMatchObject({ code: 'ENOENT' });
});

test.each([
    ['1801.456 NA', /30 分 2 秒.*30 分鐘上限/],
    ['NA true', /直播.*已錄製/],
])('explains rejection metadata from yt-dlp %s before checking for a source file', async (metadata, expected) => {
    execFile.mockImplementationOnce((_tool, _args, _options, callback) => {
        callback(null, { stdout: 'HKTRPG_VIDEO ' + metadata + '\n' });
    });
    const request = telegram({ text: '.video https://www.facebook.com/reel/123' });

    await handleSocialVideo(request);

    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(expected));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls[0][1]).toContain('--no-simulate');
});

test('explains the clip-length limit when FFprobe discovers it after download', async () => {
    videoDuration = 1801;
    const request = telegram({ text: '.video https://www.facebook.com/reel/123' });

    await handleSocialVideo(request);

    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/30 分 1 秒.*30 分鐘上限/));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
});

test.each([
    [Object.assign(new Error('private'), {code: 'SOCIAL_VIDEO_FETCH_LIMIT', size: 4_194_304, limit: 3_145_728}), /貼文頁面約 4\.0 MiB.*3 MiB/],
    [Object.assign(new Error('private'), {cause: {code: 'ENOTFOUND'}}), /網域名稱.*DNS/],
    [Object.assign(new Error('private'), {status: 404}), /找不到這個貼文頁面.*404/],
    [Object.assign(new Error('private'), {status: 503}), /HTTP 503.*未能讀取貼文頁面/],
    [Object.assign(new Error('Private URL - do not expose'), {status: 403}), /來源平台拒絕存取（HTTP 403）/],
    [Object.assign(new Error('Private URL - do not expose'), {code: 'SOCIAL_VIDEO_FETCH_LIMIT', limit: 3 * 1024 * 1024}), /3 MiB.*上限/],
    [Object.assign(new Error('Private URL - do not expose'), {name: 'TimeoutError'}), /讀取貼文頁面逾時/],
])('explains known source limits without echoing the raw error', async (error, expected) => {
    readPrimaryMedia.mockRejectedValueOnce(error);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const request = telegram({ text: '.video https://www.facebook.com/reel/123' });

    await handleSocialVideo(request);

    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(expected));
    expect(request.sendText.mock.calls[0][0]).not.toContain(error.message);
    expect(refund).toHaveBeenCalledTimes(1);
});

test.each([
    ['Private video', /設為私人/],
    ['Sign in to confirm your age', /驗證年齡/],
    ['Sign in to confirm you’re not a bot', /真人驗證/],
    ['The uploader has not made this video available in your country. This video is not available in your country.', /限制播放地區/],
    ['This video has been removed by the uploader', /已被移除/],
])('explains a YouTube restriction and refunds the request (%s)', async (detail, expected) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    execFile.mockImplementationOnce((_tool, _args, _options, callback) => {
        callback(Object.assign(new Error('Download failed'), { code: 1, stderr: 'ERROR: [youtube] xG_8bHdj-ro: ' + detail }));
    });
    const request = telegram({ text: '.video ' + youtubeWatch });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(expected));
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
});

test.each([
    ['Age-restricted content: This content is age-restricted', /年齡限制/],
    ["This content isn't available to everyone: It can't be seen by certain audiences.", /限制觀看對象/],
    ['This content is only available for registered users who follow this account', /需要以具備觀看資格的帳戶登入/],
    ['The webpage request was redirected to the login page. You have exceeded the rate-limit for accessing posts anonymously', /暫時限制匿名請求/],
    ['Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in.', /沒有提供可供匿名下載的影片/],
    ['Unable to download webpage: Failed to perform, curl: (28) Resolving timed out after 10010 milliseconds.', /DNS 查詢逾時/],
])('explains an Instagram downloader failure (%s)', async (detail, expected) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    execFile.mockImplementationOnce((_tool, _args, _options, callback) => {
        callback(Object.assign(new Error('Download failed'), { code: 1, stderr: 'ERROR: [Instagram] DemoReel_: ' + detail }));
    });
    const reel = 'https://www.instagram.com/reel/DemoReel_/';
    const request = telegram({ text: '.video ' + reel + '?dmpr=test-tracking', deleteCommand: jest.fn() });

    await handleSocialVideo(request);

    expect(execFile.mock.calls[0][1].at(-1)).toBe(reel);
    expect(request.sendText).toHaveBeenCalledTimes(1);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(expected));
    expect(request.sendText.mock.calls[0][0]).not.toContain(detail);
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(request.deleteCommand).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
});

test('rejects an oversized long clip before encoding and refunds the upload quota', async () => {
    sourceBytes = 21 * 1024 * 1024;
    videoDuration = 301;
    const request = telegram({ platform: 'Discord', groupId: '456', text: '.video https://www.facebook.com/reel/123' });
    await handleSocialVideo(request);
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/5 分 1 秒.*21\.0 MiB.*20 MiB.*5 分鐘以內/));
    expect(refund).toHaveBeenCalledTimes(1);
});

test('transcodes a five-minute clip at the Discord budget using one encoder thread', async () => {
    videoDuration = 300;
    sourceBytes = 21 * 1024 * 1024;
    const request = telegram({ platform: 'Discord', groupId: '456' });
    await handleSocialVideo(request);
    const [, args, options] = execFile.mock.calls.find(([, flags]) => flags.includes('libx264'));
    expect(args[args.indexOf('-b:v') + 1]).toBe('503k');
    expect(args[args.indexOf('-threads:v') + 1]).toBe('1');
    expect(options.timeout).toBe(90_000);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(refund).not.toHaveBeenCalled();
});

test('explains a long clip with an incompatible codec even when it fits the upload limit', async () => {
    videoDuration = 1200;
    inputVideoMetadata = { codec_name: 'hevc' };
    const request = telegram();
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringMatching(/20 分 0 秒.*hevc.*H\.264.*5 分鐘以內/));
    expect(execFile.mock.calls.some(([tool]) => tool === 'ffmpeg')).toBe(false);
    expect(request.sendMedia).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledTimes(1);
});

test('skips encoding on low memory after allowing a lighter download', async () => {
    sourceBytes = 21 * 1024 * 1024;
    readFile.mockImplementation((file, encoding) => String(file).endsWith('.info.json')
        ? jest.requireActual('node:fs/promises').readFile(file, encoding)
        : Promise.resolve(file === '/proc/meminfo' ? 'MemAvailable: 400000 kB' : 'max'));
    const request = telegram({ platform: 'Discord', groupId: '456', text: '.video https://www.facebook.com/reel/123' });
    await handleSocialVideo(request);
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(request.sendText).toHaveBeenCalledWith(expect.stringContaining('資源不足'));
    expect(refund).toHaveBeenCalledTimes(1);
});

test('requires opt-in for the Threads extractor', async () => {
    process.env.SOCIAL_VIDEO_THREADS_ENABLED = 'false';
    const request = telegram({ text: '.video https://www.threads.com/@user/post/abc' });
    await handleSocialVideo(request);
    expect(request.sendText).toHaveBeenCalledTimes(1);
    expect(execFile).not.toHaveBeenCalled();
    process.env.SOCIAL_VIDEO_THREADS_ENABLED = 'true';
    readPrimaryMedia.mockResolvedValue({ kind: 'video', url: 'https://scontent.cdninstagram.com/video.mp4' });
    downloadPostVideo.mockImplementation((url, file) => writeFile(file, 'video'));
    await handleSocialVideo(request);
    expect(downloadPostVideo).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test('posts images for a photo-only story and shares the normal daily quota', async () => {
    const image = 'https://scontent.xx.fbcdn.net/attachment.jpg';
    const attachment = { file: 'photo.jpg', name: 'social-photo-1.jpg', contentType: 'image/jpeg' };
    readPrimaryMedia.mockResolvedValue({ kind: 'images', urls: [image] });
    downloadPostImages.mockResolvedValue([attachment]);
    const request = telegram({
        platform: 'Discord', groupId: '456',
        text: '.video https://www.facebook.com/story.php?story_fbid=1607357098088246&id=Philipslightinghongkong',
        deleteCommand: jest.fn(),
    });
    await handleSocialVideo(request);
    expect(reserveVideoQuota).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).toHaveBeenCalledWith({ attachments: [attachment],
        url: 'https://www.facebook.com/Philipslightinghongkong/posts/1607357098088246/',
    });
    expect(request.deleteCommand).toHaveBeenCalledTimes(1);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
    expect(execFile).not.toHaveBeenCalled();
});

test('uses the source audio and smaller video rendition before considering encoding', async () => {
    const original = 'https://scontent.cdninstagram.com/progressive.mp4';
    const tracks = { video: 'https://scontent.cdninstagram.com/video.mp4', audio: 'https://scontent.cdninstagram.com/audio.m4a' };
    readPrimaryMedia.mockResolvedValue({ kind: 'video', url: original, tracks });
    postVideoLength.mockResolvedValue(23_795_532);
    downloadPostVideo.mockImplementation((url, file) => writeFile(file, 'part'));
    videoDuration = 94;
    const request = telegram({ platform: 'Discord', groupId: '456', text: '.video https://www.instagram.com/reel/DfttAgLhlWw/' });
    await handleSocialVideo(request);
    expect(downloadPostVideo.mock.calls.map(([url]) => url)).toEqual([tracks.video, tracks.audio]);
    expect(execFile.mock.calls.some(([, args]) => args.includes('libx264'))).toBe(false);
    expect(request.sendMedia).toHaveBeenCalledTimes(1);
});

test('each Discord command gets a busy reply when the shared slot is occupied', async () => {
    acquireVideoLease.mockResolvedValue(null);
    const createRequest = () => telegram({ platform: 'Discord', groupId: '456' });
    const commands = [createRequest(), createRequest()];
    for (const request of commands) await handleSocialVideo(request);
    const busy = 'Bot 正在處理另一段影片，一次只處理一個請求。請等完成後再試。';
    for (const request of commands) {
        expect(request.sendText).toHaveBeenCalledTimes(1);
        expect(request.sendText).toHaveBeenCalledWith(busy);
    }
    expect(reserveVideoQuota).not.toHaveBeenCalled();
});
