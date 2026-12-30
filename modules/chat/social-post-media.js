'use strict';

const { createWriteStream } = require('node:fs');
const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { load } = require('cheerio');
const { readTikTokMedia, isTikTokPhotoURL } = require('./tiktok-post-media');

const MIB = 1024 * 1024;
const crawlerHeaders = { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' };
const mediaDomains = ['cdninstagram.com', 'fbcdn.net'];
const threadsHosts = ['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'];
const instagramHosts = ['instagram.com', 'www.instagram.com'];
const facebookHosts = ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com'];
const facebookPostRoute = /^\/[\w.-]+\/posts\/(?:[^/]+\/)?(\d+|pfbid\w+)\/?$/i;
const facebookGroupPostRoute = /^\/groups\/[\w.-]+\/(?:posts|permalink)\/(\d+|pfbid\w+)\/?$/i;
const xMediaHosts = ['pbs.twimg.com', 'video.twimg.com'];
const redditPhotoHosts = ['i.redd.it', 'preview.redd.it'];
const redditVideoHost = 'v.redd.it';
const xPostRoute = /^\/(?:\w+\/status|i\/web\/status)\/(\d{1,20})(?:\/(?:video|photo)\/\d+)?\/?$/;
const redditPostRoute = /^\/(?:(?:(?:r|user)\/[\w-]+\/)?comments|gallery)\/([a-z0-9]+)(?:\/[\w-]+)?\/?$/i;
const redditVideoRoute = /^\/([a-z0-9]+)(?:\/DASHPlaylist\.mpd)?\/?$/i;
const redditPhotoRoute = /^\/[\w.-]+\.(?:jpe?g|png)$/i;

function safeURL(value, allowed) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port && allowed(url) ? url : null;
    } catch {
        return null;
    }
}

function mediaURL(value) {
    return safeURL(value, ({ hostname }) => xMediaHosts.includes(hostname) || redditPhotoHosts.includes(hostname)
        || hostname === redditVideoHost || mediaDomains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`)))?.href;
}

function isFacebookCrawlerPhoto(url) {
    return url.hostname === 'lookaside.fbsbx.com' && url.pathname === '/lookaside/crawler/media/'
        && /^\d+$/.test(url.searchParams.get('media_id') || '');
}

function photoURL(value) {
    return mediaURL(value) || safeURL(value, isFacebookCrawlerPhoto)?.href;
}

async function fetchBounded(url, allowed, { headers, signal, bytes, method = 'GET' }) {
    for (let hop = 0; hop <= 4; hop++) {
        if (!safeURL(url, allowed)) throw new Error('Unexpected media host or route');
        const response = await fetch(url, { headers, signal, method, redirect: 'manual' });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location) {
            await response.body?.cancel();
            url = new URL(location, url).href;
            continue;
        }
        if (!response.ok) {
            await response.body?.cancel();
            throw Object.assign(new Error('Media is inaccessible'), { status: response.status });
        }
        const size = Number(response.headers.get('content-length'));
        if (size > bytes) {
            await response.body?.cancel();
            throw Object.assign(new Error('Media is too large'), { code: 'SOCIAL_VIDEO_FETCH_LIMIT', limit: bytes, size });
        }
        if (method !== 'HEAD' && !response.body) {
            throw Object.assign(new Error('Media response has no body'), { code: 'SOCIAL_VIDEO_EMPTY_RESPONSE' });
        }
        return { response, url };
    }
    throw new Error('Too many media redirects');
}

async function* limitBytes(body, limit) {
    let received = 0;
    for await (const chunk of Readable.fromWeb(body)) {
        received += chunk.length;
        if (received > limit) {
            throw Object.assign(new Error('Media exceeded byte limit'), { code: 'SOCIAL_VIDEO_FETCH_LIMIT', limit });
        }
        yield chunk;
    }
}

async function readBody(response, limit) {
    const chunks = [];
    for await (const chunk of limitBytes(response.body, limit)) chunks.push(chunk);
    return Buffer.concat(chunks);
}

function* postObjects($) {
    for (const script of $('script[type="application/json"]').toArray()) {
        let data;
        try {
            data = JSON.parse($(script).text());
        } catch {
            continue;
        }
        const pending = [data];
        while (pending.length > 0) {
            const value = pending.pop();
            if (!value || typeof value !== 'object') continue;
            if (!Array.isArray(value)) yield value;
            for (const child of Object.values(value)) pending.push(child);
        }
    }
}

function isAvailable(part) {
    return Boolean(part.image || part.url || part.tracks || part.watchId);
}

// A preview can have the same length as the real album, but substitute a
// thumbnail for a clip. Keep a single ordered record, never splice previews.
function preferRecord(candidate, previous) {
    if (!previous || candidate.length !== previous.length) return !previous || candidate.length > previous.length;
    const complete = candidate.every(isAvailable);
    if (complete !== previous.every(isAvailable)) return complete;
    return candidate.filter(part => part.video).length > previous.filter(part => part.video).length;
}

function selectPostMedia(parts) {
    if (parts.length === 0) return { kind: 'empty' };
    // Preserve the single-video fallback for providers with a separate video extractor.
    if (parts.length === 1 && parts[0].video) {
        const { url, tracks, watchId, duration } = parts[0];
        return { kind: 'video', url, ...(tracks && { tracks }), ...(watchId && { watchId }), ...(duration && { duration }) };
    }
    if (!parts.every(isAvailable)) return { kind: 'incomplete' };
    if (parts.some(part => part.video)) return { kind: 'album', items: parts };
    return { kind: 'images', urls: parts.map(part => part.image) };
}

function compatibleTracks(manifest, maxBytes) {
    if (typeof manifest !== 'string' || manifest.length > 256 * 1024) return;
    const $ = load(manifest, { xmlMode: true });
    if ($('MPD').attr('type') !== 'static' || $('Period').length !== 1) return;
    const tracks = $('Representation').toArray().map(element => ({
        url: mediaURL($(element).children('BaseURL').first().text()),
        codec: $(element).attr('codecs') || '',
        bytes: Number($(element).attr('FBContentLength')),
        bandwidth: Number($(element).attr('bandwidth')) || 0,
    })).filter(track => track.url && track.bytes > 0);
    tracks.sort((left, right) => right.bandwidth - left.bandwidth);
    const audioTracks = tracks.filter(track => track.codec.startsWith('mp4a'));
    if (audioTracks.length === 0 && $('AdaptationSet[contentType="audio"]').length > 0) return;
    const budget = maxBytes - 65_536;
    const minAudioBytes = audioTracks.length > 0 ? Math.min(...audioTracks.map(track => track.bytes)) : 0;
    const video = tracks.find(track => track.codec.startsWith('avc1') && track.bytes + minAudioBytes <= budget);
    if (!video) return;
    const audio = audioTracks.find(track => track.bytes + video.bytes <= budget);
    return { video: video.url, audio: audio?.url };
}

function threadsPhoto(candidates, { original_width: width, original_height: height }) {
    const matching = (width > 0 && height > 0)
        ? candidates.filter(candidate => Math.abs(candidate.width * height - candidate.height * width) <= 0.02 * candidate.height * width)
        : [];
    const uncropped = matching.length > 0 ? matching : candidates;
    return (uncropped.find(candidate => Math.max(candidate.width, candidate.height) <= 1600) ?? uncropped[0])?.url;
}

function metaParts(post, maxBytes, threads) {
    const items = post.carousel_media?.length ? post.carousel_media : [post];
    return items.map(item => {
        if (item.media_type === 2 || item.video_versions?.length || item.video_dash_manifest) {
            const candidates = (Array.isArray(item.video_versions) ? item.video_versions : [])
                .map(version => ({ ...version, url: mediaURL(version?.url) })).filter(version => version.url);
            const preferred = candidates.find(version => Math.min(version.width, version.height) <= 720);
            return {
                video: true, url: preferred?.url || candidates[0]?.url,
                tracks: compatibleTracks(item.video_dash_manifest, maxBytes),
            };
        }
        if (item.media_type === 1) {
            const images = item.image_versions2?.candidates;
            const candidates = (Array.isArray(images) ? images : [])
                .map(candidate => ({ ...candidate, url: mediaURL(candidate?.url) })).filter(candidate => candidate.url);
            if (threads) return { image: threadsPhoto(candidates, item) };
            const preferred = candidates.find(candidate => Math.max(candidate.width, candidate.height) <= 1600);
            return { image: preferred?.url || candidates[0]?.url };
        }
        return {};
    });
}

function facebookParts(attachments) {
    const parts = [];
    const pending = [...attachments].reverse();
    let missing = 0;
    while (pending.length > 0) {
        const attachment = pending.pop();
        const styled = attachment?.styles?.attachment;
        const albums = [attachment?.all_subattachments, styled?.all_subattachments,
            attachment?.subattachments, styled?.subattachments];
        let nodes = [];
        let expected = 0;
        for (const album of albums) {
            if (!album) continue;
            const entries = Array.isArray(album.nodes) ? album.nodes : [];
            const count = Number(album.count);
            expected = Math.max(expected, Number.isInteger(count) ? count : 0,
                entries.length + (album.page_info?.has_next_page ? 1 : 0));
            if (entries.length > nodes.length) nodes = entries;
        }
        if (expected > 0) {
            // A missing entry cannot be replaced by the album's cover photo.
            missing += expected - nodes.length;
            for (let i = nodes.length - 1; i >= 0; i--) pending.push(nodes[i]);
            continue;
        }
        const media = styled?.media || attachment?.media;
        if (media?.__typename === 'Video') {
            const url = mediaURL(media.browser_native_sd_url) || mediaURL(media.browser_native_hd_url);
            const watchId = !url && /^\d+$/.test(media.id || '') ? String(media.id) : undefined;
            parts.push({ video: true, url, ...(watchId && { watchId }) });
        } else if (media?.__typename === 'Photo') {
            parts.push({ image: photoURL(media.photo_image?.uri) || photoURL(media.image?.uri) });
        } else if (media?.__typename === 'GenericAttachmentMedia' && attachment.target?.__typename === 'ExternalUrl') {
            parts.push({ image: mediaURL(media.large_share_image?.uri) });
        } else {
            missing++;
        }
    }
    return { parts, count: parts.length + missing };
}

const metaCode = (url, routes) => routes.exec(url.pathname)?.[1];
const threadRoute = /^\/(?:@[^/]+\/post|t)\/([\w-]+)\/?$/;
const instagramRoute = /^\/(?:[\w.-]+\/)?(?:p|reel|tv)\/([\w-]+)\/?$/;
const facebookPostCode = url => metaCode(url, facebookGroupPostRoute) || metaCode(url, facebookPostRoute);

// Threads shortcodes encode a numeric media ID using the URL-safe base64 alphabet.
function threadsMediaId(code) {
    if (!code || code.length > 11) return null;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (const character of code) id = id * 64n + BigInt(alphabet.indexOf(character));
    return id.toString();
}

function threadsAttachment(info) {
    if (info?.linked_inline_media) return info.linked_inline_media;
    // Threads can attach media from another post directly. Never traverse quoted_post or replies.
    const share = info?.share_info;
    if (!share?.quoted_attachment_post_unavailable) return share?.quoted_attachment_post;
}

function matchMetaPost($, code, maxBytes, threads) {
    const targetId = threads && threadsMediaId(code);
    let carousel;
    let carouselCount = 0;
    let single;
    for (const item of postObjects($)) {
        if (targetId && item.props?.mediaPk === targetId && item.entryPoint?.__dr === 'BarcelonaGeoBlockedErrorRoot.entrypoint') {
            return { kind: 'audienceRestricted' };
        }
        if (!code || (item.code !== code && item.shortcode !== code)) continue;
        const media = threads && item.media_type === 19 ? threadsAttachment(item.text_post_app_info) : item;
        if (media?.media_type === 8 || media?.carousel_media?.length || Number(media?.carousel_media_count) > 1) {
            // A post may appear in separate summary, preview and full records.
            // Pick one complete array, preserving positions even if two slides share a URL.
            const slides = Array.isArray(media.carousel_media) ? media.carousel_media : [];
            const count = Number(media.carousel_media_count);
            carouselCount = Math.max(carouselCount, Number.isInteger(count) ? count : 0, slides.length, 1);
            if (slides.length > 0 && slides.length >= (carousel?.length ?? 0) && slides.every(Boolean)) {
                const candidates = metaParts(media, maxBytes, threads);
                if (candidates.every(isAvailable) && preferRecord(candidates, carousel)) carousel = candidates;
            }
        } else if ([1, 2].includes(media?.media_type)
            && (media.image_versions2 || media.video_versions || media.video_dash_manifest)) {
            const [part] = metaParts(media, maxBytes, threads);
            if (!single || !isAvailable(single) || (part.video && !single.video)) single = part;
        }
    }
    if (carouselCount) return carousel?.length === carouselCount ? selectPostMedia(carousel) : { kind: 'incomplete' };
    return single ? selectPostMedia([single]) : null;
}

function selectRendition(variants, maxBytes, duration, audioBitrate = 0) {
    variants.sort((left, right) => right.bitrate - left.bitrate);
    if (!(duration > 0)) return variants[0]?.url;
    const maxBitrate = maxBytes * 8 * 0.9 / duration - audioBitrate;
    return (variants.find(variant => variant.bitrate > 0 && variant.bitrate <= maxBitrate) ?? variants.at(-1))?.url;
}

async function readXMedia(original, maxBytes) {
    const id = xPostRoute.exec(original.pathname)?.[1];
    if (!id) return null;
    // The token is derived from the public post ID by X's embed client.
    const token = (Number(id) / 1e15 * Math.PI).toString(36).replaceAll(/[0.]/g, '');
    const url = new URL('https://cdn.syndication.twimg.com/tweet-result');
    url.search = new URLSearchParams({ id, token });
    const bytes = MIB;
    let post;
    try {
        const { response } = await fetchBounded(url.href, target => target.origin === url.origin
            && target.pathname === url.pathname && target.searchParams.get('id') === id, {
            signal: AbortSignal.timeout(8000), bytes,
        });
        const body = await readBody(response, bytes);
        post = JSON.parse(body.toString('utf8'));
    } catch (error) {
        // Keep the existing video extractor available when public embeds are unavailable.
        const status = error?.status;
        if ([401, 403, 404, 429].includes(status) || (status >= 500 && status < 600)
            || error?.code === 'SOCIAL_VIDEO_EMPTY_RESPONSE'
            || ['TimeoutError', 'AbortError'].includes(error?.name)
            || error instanceof SyntaxError || (error instanceof TypeError && error.cause)) return null;
        throw error;
    }
    if (post?.id_str !== id || !Array.isArray(post.mediaDetails)) return null;
    return selectXMedia(xMediaParts(post.mediaDetails, maxBytes));
}

function readXExtractorMedia(url, stdout, maxBytes) {
    const id = xPostRoute.exec(new URL(url).pathname)?.[1];
    if (!id || typeof stdout !== 'string' || stdout.length > 2 * MIB) return null;
    // yt-dlp can report "no video" after receiving the complete public photo list.
    // Only inspect the requested tweet, never quoted posts, replies or unrelated pages.
    let best;
    for (const line of stdout.split(/\r?\n/)) {
        if (line.length > Math.ceil(MIB / 3) * 4 || !/^[\dA-Za-z+/]+={0,2}$/.test(line)) continue;
        let result;
        try {
            result = JSON.parse(Buffer.from(line, 'base64').toString('utf8'))?.data?.tweetResult?.result;
        } catch {
            continue;
        }
        if (result?.__typename !== 'Tweet' || result.rest_id !== id || result.legacy?.id_str !== id) continue;
        const media = result.legacy.extended_entities?.media;
        if (!Array.isArray(media) || media.length === 0) continue;
        const parts = xMediaParts(media, maxBytes);
        if (preferRecord(parts, best)) best = parts;
    }
    return best ? selectXMedia(best) : null;
}

function selectXMedia(parts) {
    if (parts.length === 1 && parts[0].video && !parts[0].url) return null;
    const result = selectPostMedia(parts);
    // Keep the expected size even when a URL is missing or fails validation.
    if (result.kind === 'incomplete') result.count = parts.length;
    return result;
}

function xMediaParts(details, maxBytes) {
    const parts = [];
    for (const media of details) {
        if (media?.type === 'photo') {
            const image = safeURL(media.media_url_https, target => target.hostname === 'pbs.twimg.com' && target.pathname.startsWith('/media/'));
            parts.push({ image: image?.href });
            continue;
        }
        if (media?.type !== 'video' && media?.type !== 'animated_gif') {
            parts.push({});
            continue;
        }
        const duration = Number(media.video_info?.duration_millis) / 1000;
        const variants = Array.isArray(media.video_info?.variants) ? media.video_info.variants : [];
        const mp4 = variants.filter(variant => variant?.content_type === 'video/mp4').map(variant => ({
            url: safeURL(variant.url, target => target.hostname === 'video.twimg.com')?.href,
            bitrate: Number(variant.bitrate) || 0,
        })).filter(variant => variant.url);
        const video = selectRendition(mp4, maxBytes, duration);
        parts.push({ video: true, url: video, ...(duration > 0 && { duration }) });
    }
    return parts;
}

async function readRedditVideo(id, maxBytes, signal = AbortSignal.timeout(8000)) {
    const url = `https://${redditVideoHost}/${id}/DASHPlaylist.mpd`;
    const bytes = 256 * 1024;
    const { response } = await fetchBounded(url, target => target.hostname === redditVideoHost
        && target.pathname === `/${id}/DASHPlaylist.mpd`, { signal, bytes });
    const body = await readBody(response, bytes);
    const $ = load(body.toString('utf8'), { xmlMode: true });
    const manifest = $('MPD').first();
    if (manifest.attr('type') !== 'static' || $('Period').length !== 1) return { kind: 'unavailable' };
    const time = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(manifest.attr('mediaPresentationDuration') || '');
    const duration = time ? (Number(time[1] || 0) * 3600 + Number(time[2] || 0) * 60 + Number(time[3] || 0)) : undefined;
    const tracks = $('Representation').toArray().map(element => {
        const track = $(element);
        const path = track.children('BaseURL').first().text().trim();
        return {
            url: /^(?:DASH_[\w.-]+|audio)$/.test(path) ? new URL(path, url).href : undefined,
            codec: track.attr('codecs') || '',
            bitrate: Number(track.attr('bandwidth')) || 0,
        };
    }).filter(track => track.url);
    const audio = tracks.find(track => track.codec.startsWith('mp4a'));
    const video = selectRendition(tracks.filter(track => track.codec.startsWith('avc1')), maxBytes, duration, audio?.bitrate);
    return video ? { kind: 'video', tracks: { video, audio: audio?.url }, duration } : { kind: 'unavailable' };
}

async function readRedditMedia(original, maxBytes) {
    if (original.hostname === 'i.redd.it' && redditPhotoRoute.test(original.pathname)) {
        return { kind: 'images', urls: [original.href] };
    }
    if (original.hostname === redditVideoHost) {
        const videoId = redditVideoRoute.exec(original.pathname)?.[1];
        return videoId ? readRedditVideo(videoId, maxBytes) : { kind: 'unavailable' };
    }

    const postId = redditPostRoute.exec(original.pathname)?.[1];
    if (!postId) return { kind: 'unavailable' };
    const path = /^\/gallery\//i.test(original.pathname) ? `/comments/${postId}/` : original.pathname;
    const embed = new URL(path, 'https://embed.reddit.com');
    const bytes = 2 * MIB;
    const { response } = await fetchBounded(embed.href, target => target.origin === embed.origin
        && redditPostRoute.exec(target.pathname)?.[1] === postId, { signal: AbortSignal.timeout(8000), bytes });
    const body = await readBody(response, bytes);
    const $ = load(body.toString('utf8'), { scriptingEnabled: false });
    const post = $(`#t3_${postId}-embed-wrapper #embed-container`).first();
    if (post.length === 0) return { kind: 'unavailable' };
    const parts = [];
    const selector = `shreddit-player[post-id="t3_${postId}"], shreddit-aspect-ratio img[src], shreddit-aspect-ratio img[data-src]`;
    const signal = AbortSignal.timeout(10_000);
    for (const element of post.find(selector).toArray()) {
        const node = $(element);
        const owner = node.closest('shreddit-post');
        const ownerId = owner.attr('post-id') || owner.attr('id');
        if (ownerId && ownerId !== 't3_' + postId) continue;
        if (node.is('img')) {
            if (node.closest('shreddit-player').length > 0) continue;
            const image = ['data-src', 'src'].map(key => safeURL(node.attr(key),
                target => redditPhotoHosts.includes(target.hostname))).find(Boolean);
            if (image) parts.push({ image: image.href });
            continue;
        }
        const video = safeURL(node.attr('src'), target => target.hostname === redditVideoHost);
        const videoId = /^\/([a-z0-9]+)\/HLSPlaylist\.m3u8$/i.exec(video?.pathname ?? '')?.[1];
        if (!videoId) return { kind: 'incomplete' };
        const clip = await readRedditVideo(videoId, maxBytes, signal);
        if (clip.kind !== 'video') return { kind: 'incomplete' };
        parts.push({ video: true, tracks: clip.tracks, duration: clip.duration });
    }
    return selectPostMedia(parts);
}

async function readPrimaryMedia(link, maxBytes = 20 * MIB) {
    const original = new URL(link.url);
    if (link.extractor === 'tiktok' || link.extractor === String.raw`tiktok,vm\.tiktok`) {
        return readTikTokMedia(original, { fetchBounded, readBody });
    }
    if (link.extractor === 'twitter.*') return readXMedia(original, maxBytes);
    if (link.extractor === 'reddit') return readRedditMedia(original, maxBytes);
    const threads = link.extractor === 'threads';
    const instagram = link.extractor === 'instagram.*';
    if (!threads && !instagram && link.extractor !== 'facebook.*') return null;
    const route = threads ? threadRoute : instagramRoute;
    const getCode = threads || instagram ? url => metaCode(url, route) : facebookPostCode;
    const code = getCode(original);
    if (!threads && !code) return null;
    const hosts = threads ? threadsHosts : instagram ? instagramHosts : facebookHosts;
    const allowed = url => hosts.includes(url.hostname)
        && (code ? getCode(url) === code : (threadRoute.test(url.pathname) || /^\/share\/[\w-]+\/?$/.test(url.pathname)));
    const bytes = 3 * MIB;
    const { response, url } = await fetchBounded(original.href, allowed, { headers: crawlerHeaders, signal: AbortSignal.timeout(10_000), bytes });
    const html = await readBody(response, bytes);
    const $ = load(html.toString('utf8'), { scriptingEnabled: false });
    if (threads || instagram) {
        const canonical = $('meta[property="og:url"]').first().attr('content');
        const canonicalURL = safeURL(canonical, allowed);
        const postCode = code || metaCode(new URL(url), route) || (canonicalURL && metaCode(canonicalURL, route));
        const media = matchMetaPost($, postCode, maxBytes, threads);
        return media || (instagram && /\/reel\//.test(original.pathname) ? null : { kind: 'unavailable' });
    }
    let parts;
    let expected = 0;
    for (const item of postObjects($)) {
        if (!Array.isArray(item.attachments)) continue;
        const permalink = safeURL(item.permalink_url || item.wwwURL, allowed);
        if (String(item.post_id) !== code && !permalink) continue;
        // Do not concatenate repeated renditions of the same Facebook story.
        const { parts: candidates, count } = facebookParts(item.attachments);
        expected = Math.max(expected, count);
        if (preferRecord(candidates, parts)) parts = candidates;
    }
    if (!parts) return { kind: 'unavailable' };
    return parts.length === expected ? selectPostMedia(parts) : { kind: 'incomplete' };
}

async function postVideoLength(url, signal = AbortSignal.timeout(5000)) {
    const { response } = await fetchBounded(url, target => Boolean(mediaURL(target)), {
        method: 'HEAD', signal, bytes: Infinity,
    });
    return Number(response.headers.get('content-length'));
}

async function downloadPostVideo(url, file, maxBytes, signal = AbortSignal.timeout(30_000)) {
    const { response } = await fetchBounded(url, target => Boolean(mediaURL(target)), {
        signal, bytes: maxBytes,
    });
    await pipeline(limitBytes(response.body, maxBytes), createWriteStream(file));
}

async function normalizePhoto(data, limit) {
    if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') return data;
    // Some public photo CDNs return WebP even when the request prefers JPEG.
    const sharp = require('sharp');
    const photo = sharp(data, { limitInputPixels: 12_000_000, failOn: 'error' });
    const result = await (async () => {
        const metadata = await photo.metadata();
        if (metadata.format !== 'webp' || metadata.pages > 1) return null;
        return photo.autoOrient().flatten({ background: 'white' }).jpeg({ quality: 90 }).toBuffer();
    })().catch(() => null);
    if (!result) throw Object.assign(new Error('Invalid or animated WebP'), { code: 'SOCIAL_VIDEO_PHOTO_FORMAT' });
    if (result.length > limit) {
        throw Object.assign(new Error('Converted image exceeds byte limit'), { code: 'SOCIAL_VIDEO_FETCH_LIMIT', limit, size: result.length });
    }
    return result;
}

async function downloadPostImages(urls, directory, parent, offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid image offset');
    const timeout = AbortSignal.timeout(urls.length > 4 ? 60_000 : 18_000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    const images = [];
    const bytes = 3 * MIB;
    for (const url of urls) {
        const allowed = isTikTokPhotoURL(new URL(url)) ? isTikTokPhotoURL : target => Boolean(photoURL(target));
        const { response } = await fetchBounded(url, allowed, {
            headers: {
                accept: 'image/jpeg,image/png',
                ...(isFacebookCrawlerPhoto(new URL(url)) && crawlerHeaders),
            },
            signal, bytes,
        });
        const data = await normalizePhoto(await readBody(response, bytes), bytes);
        const isJpeg = data.subarray(0, 3).equals(Buffer.from([0xFF, 0xD8, 0xFF]));
        const isPng = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        if (!isJpeg && !isPng) throw Object.assign(new Error('Unsupported photo encoding'), { code: 'SOCIAL_VIDEO_PHOTO_FORMAT' });
        const name = `social-photo-${offset + images.length + 1}.${isJpeg ? 'jpg' : 'png'}`;
        const file = join(directory, name);
        await writeFile(file, data);
        images.push({ file, name, contentType: isJpeg ? 'image/jpeg' : 'image/png' });
    }
    return images;
}

module.exports = {
    readPrimaryMedia, readXExtractorMedia, postVideoLength, downloadPostVideo, downloadPostImages,
    facebookPostRoute, facebookGroupPostRoute, xPostRoute, redditPostRoute, redditVideoRoute, redditPhotoRoute,
};
