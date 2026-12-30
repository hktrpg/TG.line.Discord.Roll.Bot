'use strict';

const { readTikTokMedia, isTikTokPhotoURL } = require('../modules/chat/tiktok-post-media');

const id = '7312345678901234567';
const post = new URL('https://www.tiktok.com/@author/photo/' + id);
const short = new URL('https://vm.tiktok.com/Zabc/');
const photo = 'https://p16-sign.tiktokcdn-us.com/item.jpg?sig=test';
const slide = url => ({ imageURL: { urlList: [url] } });
const item = images => ({ id, imagePost: { images } });
function page(data) {
    return '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">' + JSON.stringify({
        __DEFAULT_SCOPE__: {
            'webapp.video-detail': { itemInfo: { itemStruct: data } },
            related: item([slide(photo)]),
        },
    }) + '</script>';
}

function helpers(html, redirects = []) {
    return {
        fetchBounded: jest.fn(async (url, allowed, options) => {
            expect(options.bytes).toBe(3 * 1024 * 1024);
            for (const step of [url, ...redirects]) {
                if (!allowed(new URL(step))) throw new Error('Unexpected media host or route');
            }
            return { response: new Response(html) };
        }),
        readBody: jest.fn(async response => Buffer.from(await response.arrayBuffer())),
    };
}

test('reads all TikTok slides in order, ignoring the cover, related posts and alternative renditions', async () => {
    const urls = Array.from({ length: 35 }, (_, i) => 'https://p16-sign.tiktokcdn.com/' + i + '.jpg');
    const slides = urls.map(slide);
    slides[0].imageURL.urlList.unshift('https://example.org/invalid.jpg');
    slides[1].imageURL.urlList.push(photo);
    const data = { ...item(slides), video: { cover: photo } };
    const tools = helpers(page(data));
    await expect(readTikTokMedia(post, tools)).resolves.toEqual({ kind: 'images', urls });
    expect(tools.fetchBounded).toHaveBeenCalledTimes(1);
});

test('binds a TikTok short link to its destination post and reads the matching legacy item', async () => {
    const legacy = { ItemModule: { [id]: item([{ displayImage: { urlList: [photo] } }]) } };
    const tools = helpers('<script id="SIGI_STATE">' + JSON.stringify(legacy) + '</script>', [
        'https://www.tiktok.com/t/Zabc/', post.href + '?lang=en',
    ]);
    await expect(readTikTokMedia(short, tools)).resolves.toEqual({ kind: 'images', urls: [photo] });
});

test('album review: a TikTok preview cannot hide a longer album or missing slides', async () => {
    const second = 'https://p16-sign.tiktokcdn-us.com/second.jpg';
    const first = page(item([slide(photo)]));
    const full = page(item([slide(photo), slide(second)]));
    const partial = page(item([slide(photo), null]));
    await expect(readTikTokMedia(post, helpers(first + full))).resolves.toEqual({ kind: 'images', urls: [photo, second] });
    await expect(readTikTokMedia(post, helpers(first + partial))).resolves.toEqual({ kind: 'incomplete' });
    await expect(readTikTokMedia(post, helpers(partial + full))).resolves.toEqual({ kind: 'images', urls: [photo, second] });
});

test('album review: a www.tiktok.com/t/ share resolves to a full photo post', async () => {
    const share = new URL('https://www.tiktok.com/t/Zabc/');
    await expect(readTikTokMedia(share, helpers(page(item([slide(photo)])), [post.href])))
        .resolves.toEqual({ kind: 'images', urls: [photo] });
});

test('a mismatched ID or missing public metadata never picks a recommendation or thumbnail', async () => {
    const data = { ...item([slide(photo)]), id: '7312345678901234568' };
    await expect(readTikTokMedia(post, helpers(page(data)))).resolves.toEqual({ kind: 'unavailable' });
    await expect(readTikTokMedia(post, helpers('<script id="SIGI_STATE">malformed</script>')))
        .resolves.toEqual({ kind: 'unavailable' });
});

test('rejects incomplete TikTok photo lists instead of silently dropping untrusted images', async () => {
    const tools = helpers(page(item([slide(photo), slide('https://example.org/x.jpg')])));
    await expect(readTikTokMedia(post, tools)).resolves.toEqual({ kind: 'incomplete' });
});

test.each([
    'https://www.tiktok.com/@author/photo/12345',
    'https://www.tiktok.com/@author/video/' + id,
    'https://example.org/@author/photo/' + id,
    'https://www.tiktok.com/login',
])('blocks a TikTok photo post redirect to %s', async target => {
    const tools = helpers(page(item([slide(photo)])), [target]);
    await expect(readTikTokMedia(post, tools)).rejects.toThrow('Unexpected media host or route');
    expect(tools.readBody).not.toHaveBeenCalled();
});

test.each([
    'https://p16.tiktokcdn.com.example.org/item.jpg',
    'https://eviltiktokcdn.com/item.jpg',
    'http://p16.tiktokcdn.com/item.jpg',
    'https://u@p16.tiktokcdn.com/item.jpg',
    'https://p16.tiktokcdn.com:8080/item.jpg',
])('blocks unsafe TikTok photo URLs %s', url => {
    expect(isTikTokPhotoURL(new URL(url))).toBe(false);
});

test('direct and shortened TikTok video links keep the single-video downloader', async () => {
    const video = new URL('https://www.tiktok.com/@author/video/' + id);
    const tools = helpers('', [video.href]);
    await expect(readTikTokMedia(video, tools)).resolves.toBeNull();
    expect(tools.fetchBounded).not.toHaveBeenCalled();
    await expect(readTikTokMedia(short, tools)).resolves.toBeNull();
    expect(tools.readBody).not.toHaveBeenCalled();
});
