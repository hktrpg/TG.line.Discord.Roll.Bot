import { labelText } from './locale.mjs';
export const $ = (id) => document.querySelector('#' + id);
const glyphs = {
    left: 'M3 3v18 M7 5h14v5H7z M7 14h9v5H7z',
    centerX: 'M12 2v3m0 5v4m0 5v3 M3 5h18v5H3z M7 14h10v5H7z',
    right: 'M21 3v18 M3 5h14v5H3z M8 14h9v5H8z',
    top: 'M3 3h18 M5 7h5v14H5z M14 7h5v9h-5z',
    centerY: 'M2 12h3m5 0h4m5 0h3 M5 3h5v18H5z M14 7h5v10h-5z',
    bottom: 'M3 21h18 M5 3h5v14H5z M14 8h5v9h-5z',
    spaceX: 'M2 6h4v12H2z M10 3h4v18h-4z M18 6h4v12h-4z',
    spaceY: 'M6 2h12v4H6z M3 10h18v4H3z M6 18h12v4H6z',
    video: 'M3 6h12v12H3z M15 10l6-4v12l-6-4',
    audio: 'M10 18V5l10-2v13 M10 18a3 3 0 1 1-3-3h3 M20 16a3 3 0 1 1-3-3h3',
    caption: 'M4 8V5h16v3 M12 5v14 M8 19h8',
    live: 'M12 9a3 3 0 1 1 0 6 3 3 0 1 1 0-6 M7 6a8 8 0 0 0 0 12 M17 6a8 8 0 0 1 0 12 M4 3a12 12 0 0 0 0 18 M20 3a12 12 0 0 1 0 18',
    import: 'M12 3v12 M7 10l5 5 5-5 M4 15v5h16v-5',
    model: 'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10',
    undo: 'M9 4L3 10l6 5 M4 10h10a6 6 0 0 1 0 12',
    redo: 'M15 4l6 6-6 5 M20 10H10a6 6 0 0 0 0 12',
    stack: 'M3 8l9-5 9 5-9 5z M3 13l9 5 9-5 M3 17l9 5 9-5',
    check: 'M21 12a9 9 0 1 1-5-8 M8 11l4 4 9-10',
    folder: 'M3 5h7l2 3h9v11H3z',
    pencil: 'M4 16l12-12 4 4-12 12H4z M14 6l4 4',
    play: 'M7 4l13 8-13 8z',
    pause: 'M8 5v14 M16 5v14',
    send: 'M2 10L21 3l-7 18-3-8z M11 13L21 3',
    monitor: 'M2 4h20v13H2z M12 17v4 M8 21h8',
    expand: 'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',
    prev: 'M18 6l-9 6 9 6z M5 6v12',
    next: 'M6 6l9 6-9 6z M19 6v12',
    film: 'M3 10h18v11H3z M2 6l17-5 2 5-18 5z M7 5l3 4 M13 3l3 4',
    settings: 'M3 6h5m4 0h9 M3 17h11m4 0h3 M8 3h4v6H8z M14 14h4v6h-4z',
    stars: 'M10 4l2 6 6 2-6 2-2 6-2-6-6-2 6-2z M19 1v6m-3-3h6',
    dice: 'M12 2l9 6v10l-9 4-9-5V8z M3 8l9 5 9-5 M12 13v9 M8 13v1 M16 15v1',
    plus: 'M12 5v14 M5 12h14',
    close: 'M6 6l12 12 M6 18L18 6',
    download: 'M12 2v13 M7 10l5 5 5-5 M3 17v4h18v-4',
    dialogue: 'M3 4h18v13H11l-6 4v-4H3z M7 9h10 M7 12h6',
    note: 'M4 3h16v18H4z M8 9h8 M8 13h6',
    eye: 'M2 12q10-15 20 0-10 15-20 0 M15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
    hidden: 'M2 12q10-15 20 0-10 15-20 0 M3 2l18 19',
    more: 'M4 12h1 M11 12h1 M18 12h1',
    grip: 'M8 6v1m8-1v1 M8 12v1m8-1v1 M8 18v1m8-1v1',
};
export function icon(id) {
    const ns = 'http://www.w3.org/2000/svg',
        svg = document.createElementNS(ns, 'svg'),
        p = document.createElementNS(ns, 'path');
    for (const [key, v] of Object.entries({
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': id === 'grip' ? 3 : 1.7,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': true,
    }))
        svg.setAttribute(key, v);
    p.setAttribute('d', glyphs[id] || glyphs.stack);
    svg.append(p);
    return svg;
}
export function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
}
export function button(text, cb, cls, symbol) {
    const b = node('button', text, cls);
    b.type = 'button';
    if (symbol) b.prepend(icon(symbol));
    b.addEventListener('click', cb);
    return b;
}
let toastTimer;
export function toast(t) {
    $('toast').textContent = t;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($('toast').hidden = true), 4200);
}
export function run(fn) {
    return async (...args) => {
        try {
            await fn(...args);
        } catch (error) {
            toast(error.message);
        }
    };
}
export function download(data, name) {
    const url = URL.createObjectURL(data),
        link = node('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function api(path, options = {}) {
    const response = await fetch('/api/' + path, { signal: AbortSignal.timeout(20_000), ...options });
    const data = await response.json().catch(() => ({ error: labelText('服務回應格式不符。') }));
    if (!response.ok || data.error)
        throw Object.assign(new Error(data.error ? labelText(data.error) : labelText('服務暫時離線。')), {
            status: response.status,
        });
    return data;
}
export const reduced = matchMedia('(prefers-reduced-motion: reduce)');
