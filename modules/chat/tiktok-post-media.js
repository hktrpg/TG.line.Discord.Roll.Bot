'use strict';

const { load } = require('cheerio');

const pageHosts = new Set(['www.tiktok.com', 'tiktok.com', 'm.tiktok.com']);
const shortHosts = new Set(['vm.tiktok.com', 'vt.tiktok.com']);
const postRoute = /^\/@[\w.-]+\/(photo|video)\/(\d+)\/?$/;
const imageDomains = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com'];

function isTikTokPhotoURL(url) {
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
        && imageDomains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain));
}

function slideURL(slide) {
    for (const image of [slide?.imageURL, slide?.imageUrl, slide?.displayImage]) {
        if (!Array.isArray(image?.urlList)) continue;
        for (const candidate of image.urlList) {
            if (typeof candidate !== 'string' || !URL.canParse(candidate)) continue;
            const url = new URL(candidate);
            if (isTikTokPhotoURL(url)) return url.href;
        }
    }
}

function readSlides(html, id) {
    const $ = load(html, { scriptingEnabled: false });
    let expected = 0;
    let complete;
    for (const script of $('script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE').toArray()) {
        let data;
        try {
            data = JSON.parse($(script).text());
        } catch {
            continue;
        }
        const scope = data?.__DEFAULT_SCOPE__;
        const items = [
            scope?.['webapp.video-detail']?.itemInfo?.itemStruct,
            scope?.['webapp.photo-detail']?.itemInfo?.itemStruct,
            data?.ItemModule?.[id],
        ];
        for (const item of items) {
            if (String(item?.id) !== id) continue;
            const photos = item.imagePost?.images;
            if (!Array.isArray(photos) || photos.length === 0) continue;
            expected = Math.max(expected, photos.length);
            if (photos.length <= (complete?.length ?? 0)) continue;
            const urls = photos.map(slideURL);
            if (urls.every(Boolean)) complete = urls;
        }
    }
    if (expected === 0) return { kind: 'unavailable' };
    return complete?.length === expected ? { kind: 'images', urls: complete } : { kind: 'incomplete' };
}

function isShortLink(url) {
    return (shortHosts.has(url.hostname) && /^\/[\w-]+\/?$/.test(url.pathname))
        || (pageHosts.has(url.hostname) && /^\/t\/[\w-]+\/?$/.test(url.pathname));
}

async function readTikTokMedia(original, { fetchBounded, readBody }) {
    const initial = pageHosts.has(original.hostname) && postRoute.exec(original.pathname);
    if (initial?.[1] !== 'photo' && !isShortLink(original)) return null;

    // fetchBounded checks each manual redirect. Once the post is known, bind all
    // further redirects to its ID and type, excluding profiles and related posts.
    let post = initial;
    const allowed = url => {
        if (!post && isShortLink(url)) return true;
        if (!pageHosts.has(url.hostname)) return false;
        const route = postRoute.exec(url.pathname);
        if (!route) return false;
        post ||= route;
        return post[1] === route[1] && post[2] === route[2];
    };
    const bytes = 3 * 1024 * 1024;
    const { response } = await fetchBounded(original.href, allowed, {
        headers: { accept: 'text/html' }, signal: AbortSignal.timeout(10_000), bytes,
    });
    if (!post || post[1] === 'video') {
        await response.body?.cancel();
        return null;
    }
    const body = await readBody(response, bytes);
    return readSlides(body.toString('utf8'), post[2]);
}

module.exports = { readTikTokMedia, isTikTokPhotoURL };
