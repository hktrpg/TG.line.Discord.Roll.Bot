'use strict';

const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { readPrimaryMedia, readXExtractorMedia, downloadPostImages } = require('../modules/chat/social-post-media');

const photo = 'https://scontent.cdninstagram.com/target.jpg';
const other = 'https://scontent.cdninstagram.com/reply.mp4';
const video = 'https://scontent.cdninstagram.com/target.mp4';

const targetCode = 'DgaN9LJkfgo';
const targetPk = '4042604993982887976';
function restrictedPost(mediaPk) {
    return { entryPoint: { __dr: 'BarcelonaGeoBlockedErrorRoot.entrypoint' }, props: { mediaPk } };
}

function page(data) {
    return new Response(`<script type="application/json">${JSON.stringify(data)}</script>`);
}

function image(url) {
    return { media_type: 1, image_versions2: { candidates: [{ url }] } };
}

function clip(url) {
    return { media_type: 2, video_versions: [{ url }] };
}

afterEach(() => jest.restoreAllMocks());

test('resolves a TikTok share through the public reader and prepares a static WebP slide for chat', async () => {
    const sharp = require('sharp');
    const url = 'https://p16-sign.tiktokcdn.com/image.webp';
    const post = { id: '123', imagePost: { images: [{ imageURL: { urlList: [url] } }] } };
    const html = '<script id="SIGI_STATE">' + JSON.stringify({ ItemModule: { 123: post } }) + '</script>';
    const webp = await sharp({ create: { width: 12, height: 16, channels: 3, background: 'green' } }).webp().toBuffer();
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://www.tiktok.com/@demo/photo/123' } }))
        .mockResolvedValueOnce(new Response(html))
        .mockResolvedValueOnce(new Response(webp))
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://example.org/slide.webp' } }));
    const result = await readPrimaryMedia({ url: 'https://vm.tiktok.com/test/', extractor: String.raw`tiktok,vm\.tiktok` });
    expect(result).toEqual({ kind: 'images', urls: [url] });
    const directory = await mkdtemp(join(tmpdir(), 'test-tiktok-photo-'));
    try {
        const [file] = await downloadPostImages(result.urls, directory, undefined, 20);
        expect(file.name).toBe('social-photo-21.jpg');
        const data = await readFile(file.file);
        await expect(sharp(data).metadata()).resolves.toMatchObject({ width: 12, height: 16, format: 'jpeg' });
        await expect(downloadPostImages(result.urls, directory)).rejects.toThrow('Unexpected media host');
        expect(fetcher).toHaveBeenCalledTimes(4);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test('leaves YouTube watch URLs with numeric IDs to the video extractor', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected page request'));
    await expect(readPrimaryMedia({ url: 'https://www.youtube.com/watch?v=12345678901', extractor: 'youtube' })).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
});

test('recognizes the audience restriction screen after a successful share redirect', async () => {
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/@author/post/DgaN9LJkfgo' } }))
        .mockResolvedValueOnce(page(restrictedPost(targetPk)));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/share/_nagVul9S', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'audienceRestricted' });
});

test.each(['first', 'last'])('ignores another post’s restriction when the requested media is %s', async position => {
    const target = { code: targetCode, ...image(photo) };
    const otherRestriction = restrictedPost('4042604993982887977');
    const posts = position === 'first' ? [target, otherRestriction] : [otherRestriction, target];
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page(posts));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/' + targetCode, extractor: 'threads' }))
        .resolves.toEqual({ kind: 'images', urls: [photo] });
});

test.each([
    ['/@author/post/DgaN9LJkfgo', '4042604993982887977'],
    ['/share/_nagVul9S', targetPk],
])('keeps the cause unknown when the restriction cannot be tied to %s', async (path, mediaPk) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page(restrictedPost(mediaPk)));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com' + path, extractor: 'threads' }))
        .resolves.toEqual({ kind: 'unavailable' });
});

test('does not treat a quoted restriction message or a loaded module name as a restriction screen', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        caption: { text: "This content isn't available to everyone" }, module: 'BarcelonaGeoBlockedErrorRoot.entrypoint',
    }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/target', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'unavailable' });
});

test('resolves a Threads share and keeps the original album in order', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/@author/post/target' } }))
        .mockResolvedValueOnce(page({
            reply: { code: 'reply', ...clip(other) },
            post: { code: 'target', media_type: 8, carousel_media: [image(photo), clip(video)] },
        }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/share/GojqrMvE_', extractor: 'threads' }))
        .resolves.toEqual({
            kind: 'album', items: [{ image: photo }, expect.objectContaining({ video: true, url: video })],
        });
    expect(fetcher).toHaveBeenCalledTimes(2);
});

test('resolves a Threads share to the inline video on the requested text post only', async () => {
    const post = {
        code: 'target', media_type: 19, image_versions2: { candidates: [] },
        text_post_app_info: {
            linked_inline_media: { code: 'embedded', ...clip(video) },
            direct_replies: { edges: [{ node: { code: 'reply', ...clip(other) } }] },
        },
    };
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/@author/post/target?xmt=ref' } }))
        .mockResolvedValueOnce(page({ post, related: { ...post, code: 'other', text_post_app_info: { linked_inline_media: clip(other) } } }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/share/abc123', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'video', url: video });
});

test('resolves the explicit quoted attachment of the shared Threads post, ignoring quotes and replies', async () => {
    const attachment = { code: 'attached', ...clip(video) };
    const share = { quoted_attachment_post: attachment, quoted_post: clip(other), reposted_post: clip(other) };
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/@author/post/target?ref=share' } }))
        .mockResolvedValueOnce(page({
            post: { code: 'target', media_type: 19, text_post_app_info: { share_info: share } },
            reply: { code: 'reply', media_type: 19, text_post_app_info: { share_info: { quoted_attachment_post: clip(other) } } },
        }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/share/A1-bCd_Ef', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'video', url: video });
    expect(fetcher).toHaveBeenCalledTimes(2);
});

test('keeps the slide order of a Threads attachment and prefers existing inline media when present', async () => {
    const link = { url: 'https://www.threads.com/@author/post/target', extractor: 'threads' };
    const share = { quoted_attachment_post: { media_type: 8, carousel_media: [image(photo), clip(video)] } };
    const post = { code: 'target', media_type: 19 };
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(page({ ...post, text_post_app_info: { share_info: share } }))
        .mockResolvedValueOnce(page({ ...post, text_post_app_info: { linked_inline_media: clip(other), share_info: share } }));
    await expect(readPrimaryMedia(link)).resolves.toEqual({
        kind: 'album', items: [{ image: photo }, expect.objectContaining({ video: true, url: video })],
    });
    await expect(readPrimaryMedia(link)).resolves.toEqual({ kind: 'video', url: other });
});

test('rejects unavailable or off-site Threads attachments without following the quoted post', async () => {
    const link = { url: 'https://www.threads.com/@author/post/target', extractor: 'threads' };
    const post = share => page({ code: 'target', media_type: 19, text_post_app_info: { share_info: share } });
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(post({ quoted_attachment_post_unavailable: true, quoted_attachment_post: clip(video) }))
        .mockResolvedValueOnce(post({ quoted_attachment_post: clip('https://unrelated.example/clip.mp4'), quoted_post: clip(other) }));
    await expect(readPrimaryMedia(link)).resolves.toEqual({ kind: 'unavailable' });
    await expect(readPrimaryMedia(link)).resolves.toEqual({ kind: 'video', url: undefined });
});

test('does not use quotes or replies as an inline video for a Threads text post', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        code: 'target', media_type: 19,
        text_post_app_info: { share_info: { quoted_post: clip(other) }, direct_replies: [clip(other)] },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/target', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'unavailable' });
});

test('does not trust an off-site video URL in linked inline media', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        code: 'target', media_type: 19,
        text_post_app_info: { linked_inline_media: clip('https://unrelated.example/video.mp4') },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/target', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'video', url: undefined });
});

test('returns only images from a photo-only post even when replies and quotes contain video', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        reply: { code: 'reply', ...clip(other) },
        post: { code: 'target', ...image(photo), text_post_app_info: { share_info: { quoted_post: clip(other) } } },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/target', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'images', urls: [photo] });
});

const instagramPost = { url: 'https://www.instagram.com/p/PhotoSet123/', extractor: 'instagram.*' };
const instagramPhotos = Array.from({ length: 20 }, (_, index) => 'https://scontent.cdninstagram.com/' + (index + 1) + '.jpg');

test('reads all 20 photos from the matching Instagram carousel once, in post order', async () => {
    const post = { code: 'PhotoSet123', media_type: 8, carousel_media: instagramPhotos.map(image) };
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        related: { ...post, code: 'other', carousel_media: [image(photo)] },
        post,
        preview: { ...post, carousel_media: post.carousel_media.slice(0, 4) },
        summary: { code: post.code, ...image(photo), media_type: 8, carousel_media_count: 20 },
    }));
    await expect(readPrimaryMedia(instagramPost)).resolves.toEqual({ kind: 'images', urls: instagramPhotos });
});

test('rejects a truncated Instagram carousel or a missing photo instead of reporting a complete album', async () => {
    const post = { shortcode: 'PhotoSet123', media_type: 8, carousel_media: [image(photo), image('https://example.org/not-allowed.jpg')] };
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(page(post))
        .mockResolvedValueOnce(page({ ...post, carousel_media: [image(photo)], carousel_media_count: 20 }));
    await expect(readPrimaryMedia(instagramPost)).resolves.toEqual({ kind: 'incomplete' });
    await expect(readPrimaryMedia(instagramPost)).resolves.toEqual({ kind: 'incomplete' });
});

test('does not truncate a carousel at the former 20-item scratch budget', async () => {
    const urls = [...instagramPhotos, photo];
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        shortcode: 'PhotoSet123', media_type: 8, carousel_media: urls.map(image),
    }));
    await expect(readPrimaryMedia(instagramPost)).resolves.toEqual({ kind: 'images', urls });
});

test('keeps every video when the Instagram carousel has no photos', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        code: 'PhotoSet123', media_type: 8, carousel_media: [clip(video), clip(other)],
    }));
    await expect(readPrimaryMedia(instagramPost)).resolves.toEqual({
        kind: 'album', items: [expect.objectContaining({ url: video }), expect.objectContaining({ url: other })],
    });
});

test('keeps photos on either side of a playable Instagram clip and excludes video thumbnails', async () => {
    const pictures = instagramPhotos.slice(0, 5).map(image);
    const movie = { ...image(photo), ...clip(video) };
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        code: 'PhotoSet123', media_type: 8, carousel_media: [movie, ...pictures, movie],
    }));
    await expect(readPrimaryMedia(instagramPost)).resolves.toEqual({
        kind: 'album', items: [
            expect.objectContaining({ url: video }), ...instagramPhotos.slice(0, 5).map(url => ({ image: url })),
            expect.objectContaining({ url: video }),
        ],
    });
});

test('keeps all Threads photos in the source order', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        code: 'target', media_type: 8, carousel_media: instagramPhotos.map(image),
    }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/target', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'images', urls: instagramPhotos });
});

test('uses a complete inline Threads carousel once even with duplicate preview records', async () => {
    const link = { url: 'https://www.threads.com/@author/post/target', extractor: 'threads' };
    const pictures = instagramPhotos.slice(0, 5);
    const media = { media_type: 8, carousel_media_count: 6, carousel_media: [...pictures.map(image), clip(video)] };
    const preview = { ...media, carousel_media: media.carousel_media.slice(0, 4) };
    const post = { code: 'target', media_type: 19, text_post_app_info: { linked_inline_media: media } };
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(page([post, post, { ...preview, code: 'target' }]))
        .mockResolvedValueOnce(page({ ...preview, code: 'target' }));
    await expect(readPrimaryMedia(link)).resolves.toEqual({
        kind: 'album', items: [...pictures.map(url => ({ image: url })), expect.objectContaining({ url: video })],
    });
    await expect(readPrimaryMedia(link)).resolves.toEqual({ kind: 'incomplete' });
});

test('prefers an Instagram Reel video to its cover image', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        node: { code: 'target', ...image(photo), ...clip(video) },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.instagram.com/reel/target/', extractor: 'instagram.*' }))
        .resolves.toEqual({ kind: 'video', url: video });
});

test('selects the highest compatible rendition whose video and audio together fit the upload limit', async () => {
    const small = 'https://scontent.cdninstagram.com/small.mp4';
    const audio = 'https://scontent.cdninstagram.com/audio.m4a';
    const manifest = `<MPD type="static"><Period>
        <AdaptationSet contentType="video">
          <Representation codecs="avc1.10" bandwidth="2" FBContentLength="23000000"><BaseURL>${video}</BaseURL></Representation>
          <Representation codecs="avc1.10" bandwidth="1" FBContentLength="5000000"><BaseURL>${small}</BaseURL></Representation>
        </AdaptationSet>
        <AdaptationSet contentType="audio">
          <Representation codecs="mp4a.40.5" bandwidth="2" FBContentLength="26000000"><BaseURL>https://scontent.cdninstagram.com/hq.m4a</BaseURL></Representation>
          <Representation codecs="mp4a.40.5" bandwidth="1" FBContentLength="600000"><BaseURL>${audio}</BaseURL></Representation>
        </AdaptationSet>
    </Period></MPD>`;
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        node: { code: 'target', ...clip(video), video_dash_manifest: manifest },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.instagram.com/reel/target/', extractor: 'instagram.*' }))
        .resolves.toEqual({ kind: 'video', url: video, tracks: { video: small, audio } });
});

test('uses the Facebook main post card image instead of a different story video or Open Graph thumbnail', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        related: {
            post_id: '555', attachments: [{ media: { __typename: 'Video', browser_native_sd_url: other } }],
        },
        story: {
            post_id: '123', attachments: [{
                target: { __typename: 'ExternalUrl' },
                styles: { attachment: { media: { __typename: 'GenericAttachmentMedia', large_share_image: { uri: photo } } } },
            }],
        },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.facebook.com/page/posts/123/', extractor: 'facebook.*' }))
        .resolves.toEqual({ kind: 'images', urls: [photo] });
});

test('does not substitute the video thumbnail if the post says it has a video and its URL is unavailable', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        node: { code: 'target', media_type: 8, carousel_media: [image(photo), clip('https://unrelated.example/video.mp4')] },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/target', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'incomplete' });
});

test('matches a Facebook pfbid permalink to the numeric story and downloads its crawler photo', async () => {
    const permalink = 'https://www.facebook.com/author/posts/pfbidExample/';
    const url = 'https://lookaside.fbsbx.com/lookaside/crawler/media/?media_id=456';
    const fetcher = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(page({
            unrelated: { post_id: '999', permalink_url: 'https://example.com/author/posts/pfbidExample/', attachments: [{ media: { __typename: 'Photo', image: { uri: photo } } }] },
            story: {
                post_id: '123', permalink_url: permalink,
                attachments: [{ styles: { attachment: { media: { __typename: 'Photo', photo_image: { uri: url } } } } }],
            },
        }))
        .mockResolvedValueOnce(new Response(Buffer.from([255, 216, 255, 1])));
    const result = await readPrimaryMedia({ url: permalink, extractor: 'facebook.*' });
    expect(result).toEqual({ kind: 'images', urls: [url] });
    const directory = await mkdtemp(join(tmpdir(), 'test-social-lookaside-'));
    try {
        await expect(downloadPostImages(result.urls, directory)).resolves.toEqual([expect.objectContaining({ contentType: 'image/jpeg' })]);
        expect(fetcher).toHaveBeenLastCalledWith(url, expect.objectContaining({
            headers: expect.objectContaining({ 'user-agent': expect.any(String) }),
        }));
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test('reads the requested Facebook group post and keeps its video and photo', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        story: { post_id: '123', attachments: [
            { media: { __typename: 'Video', browser_native_sd_url: video } },
            { media: { __typename: 'Photo', image: { uri: photo } } },
        ] },
        anotherStory: { post_id: '789', attachments: [{ media: { __typename: 'Video', browser_native_sd_url: other } }] },
    }));
    await expect(readPrimaryMedia({ url: 'https://www.facebook.com/groups/456/permalink/123/', extractor: 'facebook.*' }))
        .resolves.toEqual({
            kind: 'album', items: [expect.objectContaining({ video: true, url: video }), { image: photo }],
        });
});

test('preserves nested Facebook attachments beyond four, detects incomplete previews and ignores duplicates', async () => {
    const link = { url: 'https://www.facebook.com/page/posts/123/', extractor: 'facebook.*' };
    const photos = instagramPhotos.slice(0, 5);
    const nodes = [
        ...photos.map(uri => ({ media: { __typename: 'Photo', image: { uri } } })),
        { media: { __typename: 'Video', id: '111' } },
        { media: { __typename: 'Video', browser_native_hd_url: video } },
    ];
    const album = { count: nodes.length, nodes };
    const story = { post_id: '123', attachments: [{ styles: { attachment: { all_subattachments: album } } }] };
    const preview = { post_id: '123', attachments: [{ all_subattachments: { ...album, nodes: nodes.slice(0, 4) } }] };
    const truncated = { ...preview, attachments: [{ all_subattachments: { nodes: nodes.slice(0, 6) } }] };
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([story, story, preview])).mockResolvedValueOnce(page([preview, truncated]));
    await expect(readPrimaryMedia(link)).resolves.toEqual({
        kind: 'album', items: [
            ...photos.map(url => ({ image: url })),
            expect.objectContaining({ video: true, watchId: '111' }),
            expect.objectContaining({ video: true, url: video }),
        ],
    });
    await expect(readPrimaryMedia(link)).resolves.toEqual({ kind: 'incomplete' });
});

test.each([
    ['instagram.*', 'https://www.instagram.com/p/target/'],
    ['threads', 'https://www.threads.com/@user/post/target'],
])('album review: %s prefers the full video to its cover even with equal slide counts', async (extractor, url) => {
    const full = { code: 'target', media_type: 8, carousel_media: [image(photo), clip(video)] };
    const preview = { ...full, carousel_media: [image(photo), image(photo)] };
    const coverOnly = { code: 'target', ...image(photo), carousel_media_count: 2 };
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([full, preview])).mockResolvedValueOnce(page(coverOnly));
    await expect(readPrimaryMedia({ extractor, url })).resolves.toEqual({
        kind: 'album', items: [{ image: photo }, expect.objectContaining({ video: true, url: video })],
    });
    await expect(readPrimaryMedia({ extractor, url })).resolves.toEqual({ kind: 'incomplete' });
});

test('album review: null Meta renditions do not hide working images or videos', async () => {
    const first = image(photo);
    const second = clip(video);
    first.image_versions2.candidates.unshift(null);
    second.video_versions.unshift(null);
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({
        code: 'target', media_type: 8, carousel_media: [first, second],
    }));
    await expect(readPrimaryMedia({ url: 'https://www.instagram.com/p/target/', extractor: 'instagram.*' }))
        .resolves.toMatchObject({ kind: 'album', items: [{ image: photo }, { video: true, url: video }] });
});

test('album review: Facebook reads nested subattachments and rejects unidentified slides', async () => {
    const link = { url: 'https://www.facebook.com/page/posts/123/', extractor: 'facebook.*' };
    const picture = { media: { __typename: 'Photo', image: { uri: photo } } };
    const movie = { media: { __typename: 'Video', browser_native_sd_url: video } };
    const story = attachments => ({ post_id: '123', attachments });
    const subattachments = { count: 2, nodes: [picture, movie] };
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(page(story([{ ...picture, subattachments }])))
        .mockResolvedValueOnce(page(story([{ all_subattachments: { count: 2, nodes: [picture, { media: { __typename: 'Unknown' } }] } }])))
        .mockResolvedValueOnce(page([story([picture, movie]), story([picture, picture])]));
    const expected = { kind: 'album', items: [{ image: photo }, expect.objectContaining({ video: true, url: video })] };
    await expect(readPrimaryMedia(link)).resolves.toEqual(expected);
    await expect(readPrimaryMedia(link)).resolves.toEqual({ kind: 'incomplete' });
    await expect(readPrimaryMedia(link)).resolves.toEqual(expected);
});

test('album review: Reddit keeps lazy-loaded slides and excludes a nested unrelated post', async () => {
    const first = 'https://i.redd.it/first.png';
    const second = 'https://preview.redd.it/second.jpg';
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(
        '<div id="t3_abc-embed-wrapper"><div id="embed-container"><shreddit-aspect-ratio>'
        + '<img data-src="' + first + '" src="https://i.redd.it/preview.jpg"><img data-src="' + second + '">'
        + '<shreddit-post id="t3_def" post-id="t3_def"><img src="https://i.redd.it/other.jpg"></shreddit-post>'
        + '</shreddit-aspect-ratio></div></div>'));
    await expect(readPrimaryMedia({ url: 'https://www.reddit.com/gallery/abc', extractor: 'reddit' }))
        .resolves.toEqual({ kind: 'images', urls: [first, second] });
});

test('keeps the original aspect ratio when choosing a smaller Threads image', async () => {
    const portrait = 'https://scontent.cdninstagram.com/portrait.jpg';
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page({ post: {
        code: 'target', media_type: 1, original_width: 1500, original_height: 4000,
        image_versions2: { candidates: [
            { url: photo, width: 640, height: 640 },
            { url: portrait, width: 480, height: 1280 },
        ] },
    } }));
    await expect(readPrimaryMedia({ url: 'https://www.threads.com/@author/post/target', extractor: 'threads' }))
        .resolves.toEqual({ kind: 'images', urls: [portrait] });
});

test.each([
    ['a 503 response', () => new Response(null, { status: 503 })],
    ['invalid JSON', () => new Response('Not JSON')],
    ['an empty response', () => new Response(null)],
    ['a timeout', () => { throw new DOMException('Timed out', 'TimeoutError'); }],
    ['a network failure', () => { throw new TypeError('fetch failed', { cause: new Error('Network unavailable') }); }],
])('lets the video extractor take over when the X preview returns %s', async (_description, preview) => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => preview());
    await expect(readPrimaryMedia({ url: 'https://x.com/user/status/123', extractor: 'twitter.*' })).resolves.toBeNull();
});

const xStatus = 'https://x.com/user/status/123';
const xImage = { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/target.png' };
function extractorPage(media, overrides = {}) {
    const result = {
        __typename: 'Tweet', rest_id: '123',
        legacy: { id_str: '123', extended_entities: { media } },
        ...overrides,
    };
    return Buffer.from(JSON.stringify({ data: { tweetResult: { result } } })).toString('base64');
}

test('X fallback reads only the requested tweet and preserves mixed media order and size limits', () => {
    const clip = 'https://video.twimg.com/clip/small.mp4';
    const output = [
        '[twitter] Downloading page', 'eyInvalidBase64', extractorPage([xImage], { rest_id: '124' }),
        extractorPage([{ type: 'video', video_info: { duration_millis: 20_000, variants: [
            { content_type: 'video/mp4', url: 'https://video.twimg.com/clip/big.mp4', bitrate: 5_000_000 },
            { content_type: 'video/mp4', url: clip, bitrate: 500_000 },
        ] } }, xImage]),
    ].join('\r\n');
    expect(readXExtractorMedia(xStatus, output, 2 * 1024 * 1024)).toEqual({
        kind: 'album', items: [{ video: true, url: clip, duration: 20 }, { image: xImage.media_url_https }],
    });
});

test.each([
    extractorPage([xImage], { rest_id: '124' }),
    extractorPage([xImage], { legacy: { id_str: '124', extended_entities: { media: [xImage] } } }),
    extractorPage([xImage], { __typename: 'TweetUnavailable' }),
    extractorPage([], { quoted_status_result: { result: { legacy: { extended_entities: { media: [xImage] } } } } }),
    extractorPage([xImage]) + '\n' + 'x'.repeat(2 * 1024 * 1024),
])('ignores foreign, unavailable, quoted or oversized X responses %#', output => {
    expect(readXExtractorMedia(xStatus, output, 1024)).toBeNull();
});

test('rejects a partial X fallback album if one photo is outside the allowed host', () => {
    const output = extractorPage([xImage, { type: 'photo', media_url_https: 'https://example.org/media/other.jpg' }]);
    expect(readXExtractorMedia(xStatus, output, 1024)).toEqual({ kind: 'incomplete', count: 2 });
});

test('an X preview redirect to an unapproved host is still rejected', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, {
        status: 302, headers: { location: 'https://unrelated.example/preview' },
    }));
    await expect(readPrimaryMedia({ url: 'https://x.com/user/status/123', extractor: 'twitter.*' }))
        .rejects.toThrow('Unexpected media host or route');
});

test('reads X photos from the requested public post and ignores the quoted post', async () => {
    const url = 'https://pbs.twimg.com/media/target.jpg';
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
        id_str: '123',
        mediaDetails: [{ type: 'photo', media_url_https: url }],
        quoted_tweet: { mediaDetails: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/quote.jpg' }] },
    }));
    await expect(readPrimaryMedia({ url: 'https://x.com/user/status/123/photo/1', extractor: 'twitter.*' }))
        .resolves.toEqual({ kind: 'images', urls: [url] });
});

test('fails closed on foreign X photo URLs in the album', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
        id_str: '123', mediaDetails: [
            { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/target.jpg' },
            { type: 'photo', media_url_https: 'https://unrelated.example/photo.jpg' },
        ],
    }));
    await expect(readPrimaryMedia({ url: 'https://x.com/user/status/123', extractor: 'twitter.*' }))
        .resolves.toEqual({ kind: 'incomplete', count: 2 });
});

test('chooses a bounded X MP4 rendition for each clip alongside the attached photo', async () => {
    const url = 'https://video.twimg.com/clip/small.mp4';
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
        id_str: '123',
        mediaDetails: [
            { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/target.jpg' },
            { type: 'video', video_info: { duration_millis: 20_000, variants: [
                { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/clip/master.m3u8' },
                { content_type: 'video/mp4', bitrate: 5_000_000, url: 'https://video.twimg.com/clip/big.mp4' },
                { content_type: 'video/mp4', bitrate: 500_000, url },
            ] } },
            { type: 'animated_gif', video_info: { variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/animated.mp4' }] } },
        ],
    }));
    await expect(readPrimaryMedia({ url: 'https://x.com/user/status/123', extractor: 'twitter.*' }, 2 * 1024 * 1024))
        .resolves.toEqual({ kind: 'album', items: [
            { image: 'https://pbs.twimg.com/media/target.jpg' },
            { video: true, url, duration: 20 },
            { video: true, url: 'https://video.twimg.com/animated.mp4' },
        ] });
});

test('keeps only the main Reddit embed images in album order', async () => {
    const first = 'https://preview.redd.it/post-1.jpg?width=640&auto=webp';
    const second = 'https://i.redd.it/post-2.png';
    const html = `
      <div id="t3_other-embed-wrapper"><div id="embed-container">
          <shreddit-aspect-ratio><img src="https://i.redd.it/other.jpg"></shreddit-aspect-ratio>
      </div></div>
      <div id="t3_abc-embed-wrapper"><div id="embed-container">
          <img src="https://i.redd.it/avatar.jpg">
          <shreddit-aspect-ratio><img src="${first}"><img src="${second}"></shreddit-aspect-ratio>
          <shreddit-aspect-ratio><img src="https://unrelated.example/photo.jpg"></shreddit-aspect-ratio>
      </div></div>`;
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(html));
    await expect(readPrimaryMedia({ url: 'https://www.reddit.com/r/aww/comments/abc/album/', extractor: 'reddit' }))
        .resolves.toEqual({ kind: 'images', urls: [first, second] });
    expect(fetcher).toHaveBeenCalledWith('https://embed.reddit.com/r/aww/comments/abc/album/', expect.anything());
});

test('keeps all Reddit gallery photos and players in DOM order, excluding player covers and other posts', async () => {
    const photos = Array.from({ length: 5 }, (_, i) => 'https://i.redd.it/p' + i + '.jpg');
    const player = id => `<shreddit-player post-id="t3_abc" src="https://v.redd.it/${id}/HLSPlaylist.m3u8">
        <img src="https://i.redd.it/thumbnail.jpg"></shreddit-player>`;
    const pageHtml = `<div id="t3_abc-embed-wrapper"><div id="embed-container"><shreddit-aspect-ratio>
        ${player('first')}${photos.map(src => '<img src="' + src + '">').join('')}${player('last')}
        <shreddit-player post-id="t3_zzz" src="https://v.redd.it/other/HLSPlaylist.m3u8"></shreddit-player>
        </shreddit-aspect-ratio></div></div>`;
    const manifest = '<MPD type="static"><Period><Representation codecs="avc1.123"><BaseURL>DASH_360.mp4</BaseURL></Representation></Period></MPD>';
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(pageHtml))
        .mockResolvedValueOnce(new Response(manifest)).mockResolvedValueOnce(new Response(manifest));
    await expect(readPrimaryMedia({ url: 'https://www.reddit.com/gallery/abc', extractor: 'reddit' })).resolves.toEqual({
        kind: 'album', items: [
            expect.objectContaining({ video: true, tracks: { video: 'https://v.redd.it/first/DASH_360.mp4' } }),
            ...photos.map(url => ({ image: url })),
            expect.objectContaining({ video: true, tracks: { video: 'https://v.redd.it/last/DASH_360.mp4' } }),
        ],
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher).toHaveBeenCalledWith('https://embed.reddit.com/comments/abc/', expect.anything());
});

test('selects a native Reddit video and its separate audio without opening foreign tracks', async () => {
    const html = `<div id="t3_abc-embed-wrapper"><div id="embed-container">
      <shreddit-player post-id="t3_abc" src="https://v.redd.it/clip/HLSPlaylist.m3u8?f=hd"></shreddit-player>
    </div></div>`;
    const manifest = `<MPD type="static" mediaPresentationDuration="PT1M2.5S"><Period><AdaptationSet>
      <Representation codecs="avc1.123" bandwidth="300000"><BaseURL>DASH_360.mp4</BaseURL></Representation>
      <Representation codecs="avc1.123" bandwidth="1000000"><BaseURL>https://unrelated.example/clip.mp4</BaseURL></Representation>
      <Representation codecs="mp4a.40.2" bandwidth="128000"><BaseURL>audio</BaseURL></Representation>
    </AdaptationSet></Period></MPD>`;
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(html)).mockResolvedValueOnce(new Response(manifest));
    await expect(readPrimaryMedia({ url: 'https://www.reddit.com/r/aww/comments/abc/video/', extractor: 'reddit' }))
        .resolves.toEqual({
            kind: 'video', duration: 62.5,
            tracks: { video: 'https://v.redd.it/clip/DASH_360.mp4', audio: 'https://v.redd.it/clip/audio' },
        });
    expect(fetcher).toHaveBeenNthCalledWith(2, 'https://v.redd.it/clip/DASHPlaylist.mpd', expect.anything());
});

test('validates CDN redirects and writes only supported image formats within the file-size limit', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'test-social-photo-'));
    try {
        const fetcher = jest.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://unrelated.example/file.jpg' } }))
            .mockResolvedValueOnce(new Response(null, { headers: { 'content-length': String(4 * 1024 * 1024) } }))
            .mockResolvedValueOnce(new Response(Buffer.from([255, 216, 255, 1])));
        await expect(downloadPostImages([photo], directory)).rejects.toThrow('Unexpected media host');
        expect(fetcher).toHaveBeenCalledTimes(1);
        await expect(downloadPostImages([photo], directory)).rejects.toThrow('too large');
        const [attachment] = await downloadPostImages([photo], directory);
        expect(attachment).toMatchObject({ name: 'social-photo-1.jpg', contentType: 'image/jpeg' });
        fetcher.mockResolvedValueOnce(new Response(Buffer.from([255, 216, 255, 2])));
        const [next] = await downloadPostImages([photo], directory, undefined, 10);
        expect(next.name).toBe('social-photo-11.jpg');
        await expect(readFile(attachment.file)).resolves.toEqual(Buffer.from([255, 216, 255, 1]));
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
