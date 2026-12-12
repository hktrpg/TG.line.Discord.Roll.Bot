import { labelText as t } from './locale.mjs';

export const mediaTypes = {
    mp4: 'video/mp4',
    webm: 'video/webm',
    ogv: 'video/ogg',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    oga: 'audio/ogg',
    opus: 'audio/ogg',
    weba: 'audio/webm',
};
export const isMedia = (l) => l?.kind === 'video' || l?.kind === 'audio';
export function validMedia(id, url) {
    if (typeof url !== 'string' || url.length > 16_777_250 || !/^(video|audio)-[a-f0-9-]{36}$/.test(id))
        return false;
    const match = /^data:([a-z]+\/[a-z0-9]+);base64,[A-Za-z0-9+/]+={0,2}$/.exec(url);
    return (
        !!match && Object.values(mediaTypes).includes(match[1]) && match[1].startsWith(id.slice(0, 5) + '/')
    );
}

export async function loadMedia(data, repaint) {
    const el = document.createElement(data.startsWith('data:audio/') ? 'audio' : 'video');
    const response = await fetch(data);
    const url = URL.createObjectURL(await response.blob());
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    const events = new AbortController();
    const listen = (key, fn) => el.addEventListener(key, fn, { signal: events.signal });
    el.dispose = () => {
        events.abort();
        el.pause();
        el.removeAttribute('src');
        el.load();
        URL.revokeObjectURL(url);
    };
    let timeout;
    try {
        await new Promise((resolve, reject) => {
            const fail = () => reject(new Error(t('無法播放此格式，請檢查編碼或改用其他檔案。')));
            listen('error', fail);
            listen('loadeddata', resolve);
            timeout = setTimeout(fail, 15_000);
            el.src = url;
        });
        if (
            !Number.isFinite(el.duration) ||
            (el.tagName === 'VIDEO' && (!el.videoWidth || el.videoWidth * el.videoHeight > 4096 * 2160))
        )
            throw new Error(t('請選有固定長度及不超過 4K 的媒體。'));
        el.width = el.videoWidth;
        el.height = el.videoHeight;
        if (repaint)
            for (const key of ['seeked', 'play', 'pause', 'ended', 'volumechange']) listen(key, repaint);
        return el;
    } catch (error) {
        el.dispose();
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

export function pauseMedia(images, layers = []) {
    const active = new Set(layers.filter((l) => isMedia(l) && l.visible).map((l) => l.asset));
    for (const [id, item] of images) if (item.pause && !active.has(id) && !item.paused) item.pause();
}

export function mediaCommands(el) {
    const seek = (seconds) => {
        el.currentTime = Math.max(0, Math.min(el.duration, el.currentTime + seconds));
    };
    return {
        j: () => seek(-5),
        k: () => (el.paused ? el.play() : el.pause()),
        l: () => seek(5),
        m: () => {
            el.muted = !el.muted;
        },
        loop: () => {
            el.loop = !el.loop;
            el.dispatchEvent(new Event('loopchange'));
        },
    };
}
export function mediaMenu(el) {
    const cmd = mediaCommands(el);
    return [
        [el.paused ? '播放' : '暫停', cmd.k, 'K'],
        ['後退 5 秒', cmd.j, 'J'],
        ['前進 5 秒', cmd.l, 'L'],
        ['靜音', cmd.m, 'M', () => el.muted],
        ['循環播放', cmd.loop, '', () => el.loop],
    ];
}
