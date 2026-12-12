import presets from './formats.json' with { type: 'json' };

export const formats = Object.freeze(presets);
export const dimensions = (scene) => formats[scene.ratio || '16:9'];
export const transformDefaults = {
    scale: 100,
    rotation: 0,
    skew: 0,
    distort: 0,
    perspective: 0,
    warp: 0,
    flip: false,
    flipY: false,
};
export const blends = ['source-over', 'multiply', 'screen', 'overlay', 'soft-light', 'difference'];
export const titleStyles = [
    'glass',
    'cinema',
    'paper',
    'neon',
    'stamp',
    'outline',
    'plain',
    'ribbon',
    'none',
];
export const titlePositions = [
    'top-left',
    'top-center',
    'top-right',
    'bottom-left',
    'bottom-center',
    'bottom-right',
];

export function validStyle(layer) {
    const range = (key, max) =>
        layer[key] === undefined || (Number.isFinite(layer[key]) && Math.abs(layer[key]) <= max);
    return (
        range('rotation', 180) &&
        range('skew', 60) &&
        range('distort', 60) &&
        range('perspective', 60) &&
        range('warp', 60) &&
        (layer.blend === undefined || blends.includes(layer.blend)) &&
        ['flipY', 'locked', 'showBackground', 'showTitle', 'showText'].every(
            (key) => layer[key] === undefined || typeof layer[key] === 'boolean',
        )
    );
}

// Positions in old projects are normalized to a 1280 x 720 stage. Content uses square pixels.
export function geometry(l, width, height, w, h) {
    const scale = l.scale / 100;
    const matrix = new DOMMatrix()
        .translate((l.x * width) / 1280, (l.y * height) / 720)
        .rotate(l.rotation || 0)
        .skewX(l.skew || 0)
        .scale(scale * (l.flip ? -1 : 1), scale * (l.flipY ? -1 : 1));
    const inverse = matrix.inverse();
    const project = (x, y) => matrix.transformPoint({ x, y });
    const edge = (u, side) => project((u * w) / 2, edges(l, u, h)[side]);
    function local(x, y) {
        const p = inverse.transformPoint({ x, y });
        const [top, bottom] = edges(l, (2 * p.x) / w, h);
        return { x: p.x, y: ((p.y - top) / (bottom - top) - 0.5) * h };
    }
    function contains(x, y) {
        const p = local(x, y);
        return Math.abs(p.x) <= w / 2 && Math.abs(p.y) <= h / 2;
    }
    return { matrix, project, local, contains, edge, w, h };
}

// Map each vertical strip to its own two edge heights. Perspective tapers both edges,
// distortion moves the upper edge only, and a parabolic bend keeps the ends fixed.
function edges(l, u, h) {
    const middle = ((l.warp || 0) * (1 - u * u)) / 100;
    const half = (1 + (u * (l.perspective || 0)) / 100) / 2;
    const top = middle - half + (u * (l.distort || 0)) / 100;
    return [Math.min(top, middle + half - 0.08) * h, (middle + half) * h];
}
const warped = new WeakMap();
export function drawDeformed(c, l, w, h, spin, draw) {
    if (!l.distort && !l.perspective && !l.warp) return draw(c);
    // Position, opacity and rotation are applied outside the warped bitmap.
    const key = JSON.stringify([
        w,
        h,
        l.distort,
        l.perspective,
        l.warp,
        l.asset,
        l.yaw,
        l.pitch,
        l.name,
        l.text,
        l.speaker,
        l.box,
        l.style,
        l.display,
        l.showBackground,
        l.showText,
        l.showTitle,
        l.filter,
        l.dice,
        l.kind === 'dice' ? spin : 0,
    ]);
    const cached = warped.get(l);
    if (cached?.key === key) {
        c.drawImage(cached.image, -w / 2, -2 * h, w, 4 * h);
        return;
    }
    const buffer = document.createElement('canvas');
    const ratio = Math.min(1, 1440 / Math.max(w, h), Math.sqrt(1_000_000 / (w * h)));
    buffer.width = Math.ceil(w * ratio);
    buffer.height = Math.ceil(h * ratio);
    const ctx = buffer.getContext('2d');
    ctx.scale(buffer.width / w, buffer.height / h);
    ctx.translate(w / 2, h / 2);
    draw(ctx);
    // Paint before rotating to keep adjacent strips on integer pixel boundaries.
    const output = document.createElement('canvas');
    output.width = buffer.width;
    output.height = buffer.height * 4;
    const out = output.getContext('2d');
    for (let i = 0; i < buffer.width; i++) {
        const [a, b] = edges(l, (2 * i + 1) / buffer.width - 1, buffer.height);
        out.drawImage(buffer, i, 0, 1, buffer.height, i, output.height / 2 + a, 1, b - a);
    }
    warped.set(l, { key, image: output });
    c.drawImage(output, -w / 2, -2 * h, w, 4 * h);
}
