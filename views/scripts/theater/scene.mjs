import { isMedia, validMedia, loadMedia } from './media.mjs';
import { labelText } from './locale.mjs';
import { dimensions, formats, drawDeformed, geometry, validStyle } from './geometry.mjs';
import { drawTitle, titleStyles, titlePositions } from './title.mjs';
import { drawDie } from './dice.mjs';

export const W = 1280,
    H = 720,
    art = ['observatory', 'library', 'harbor', 'astronomer'];
export const names = {
    video: labelText('影片'),
    audio: labelText('音訊'),
    caption: labelText('字幕'),
    background: labelText('背景'),
    portrait: labelText('角色立繪'),
    raster: labelText('像素圖層'),
    model: labelText('3D 模型'),
    dialogue: labelText('對話框'),
    note: labelText('情報卡'),
    dice: labelText('擲骰結果'),
};
export function layer(kind, extra = {}) {
    const positions = {
        video: [640, 360],
        audio: [640, 360],
        caption: [640, 620],
        background: [640, 360],
        portrait: [340, 440],
        raster: [640, 360],
        model: [640, 340],
        dialogue: [640, 608],
        note: [840, 270],
        dice: [820, 265],
    };
    const [x, y] = positions[kind];
    return {
        kind,
        name: names[kind],
        x,
        y,
        scale: 100,
        opacity: 100,
        visible: true,
        flip: false,
        filter: 'none',
        ...extra,
    };
}
export function scene(name, asset = 'observatory', speech = '') {
    return {
        name,
        particle: 'stars',
        tone: 'none',
        shade: 24,
        transition: 'fade',
        seconds: 6,
        layers: [
            layer('background', { asset, name }),
            layer('portrait', { asset: 'astronomer', name: labelText('莉賽雅') }),
            layer('dialogue', {
                speaker: labelText('莉賽雅'),
                text: speech,
                box: 'glass',
                name: labelText('角色對話'),
            }),
        ],
    };
}
export function example() {
    const scenes = [
        scene(labelText('午夜觀測室'), 'observatory', labelText('你也聽見了嗎？星星之間，似乎有人在低語。')),
        scene(labelText('禁書之館'), 'library', labelText('這張星圖上，竟然標出了明天的航線。')),
        scene(labelText('霧港碼頭'), 'harbor', labelText('最後一盞燈熄滅前，我們必須找到那艘船。')),
    ];
    scenes[1].particle = 'embers';
    scenes[2].particle = 'rain';
    return { version: 1, name: labelText('星軌下的密室'), scenes, assets: {} };
}

const between = (v, a, b) => Number.isFinite(v) && v >= a && v <= b;
const str = (v, n) => typeof v === 'string' && v.length <= n;
export function valid(p) {
    if (
        !p ||
        p.version !== 1 ||
        !str(p.name, 60) ||
        !Array.isArray(p.scenes) ||
        !between(p.scenes.length, 1, 32) ||
        !p.assets ||
        typeof p.assets !== 'object' ||
        Array.isArray(p.assets)
    )
        return false;
    const entries = Object.entries(p.assets);
    if (
        entries.length > 40 ||
        entries.some(([id, url]) => {
            if (id.startsWith('video-') || id.startsWith('audio-')) return !validMedia(id, url);
            if (/^model-[a-f0-9-]{36}$/.test(id))
                return (
                    !str(url, 11_185_000) ||
                    !/^data:model\/(?:gltf-binary|gltf\+json|obj);base64,[A-Za-z0-9+/=]+$/.test(url)
                );
            return (
                !/^img-[a-f0-9-]{36}$/.test(id) ||
                !str(url, 3_000_000) ||
                !/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(url)
            );
        }) ||
        entries.reduce((sum, [, url]) => sum + url.length, 0) > 20_000_000
    )
        return false;
    return p.scenes.every(
        (s) =>
            s &&
            str(s.name, 60) &&
            (s.ratio === undefined || (typeof s.ratio === 'string' && Object.hasOwn(formats, s.ratio))) &&
            (s.titleStyle === undefined || titleStyles.includes(s.titleStyle)) &&
            (s.titlePosition === undefined || titlePositions.includes(s.titlePosition)) &&
            (s.titleSize === undefined || between(s.titleSize, 16, 42)) &&
            (s.titleColor === undefined ||
                (typeof s.titleColor === 'string' && /^#[a-f\d]{6}$/i.test(s.titleColor))) &&
            (s.script === undefined || str(s.script, 12_000)) &&
            (s.cueIndex === undefined || (Number.isInteger(s.cueIndex) && between(s.cueIndex, -1, 12_000))) &&
            between(s.seconds, 2, 90) &&
            between(s.shade, 0, 80) &&
            ['fade', 'slide', 'cut'].includes(s.transition) &&
            ['none', 'dusk', 'gold', 'ice', 'mono'].includes(s.tone) &&
            ['none', 'stars', 'rain', 'snow', 'embers'].includes(s.particle) &&
            Array.isArray(s.layers) &&
            s.layers.length <= 16 &&
            s.layers.every((l) => {
                if (
                    !l ||
                    !str(l.name, 60) ||
                    !validStyle(l) ||
                    (l.sceneImage !== undefined && typeof l.sceneImage !== 'boolean') ||
                    !between(l.scale, 20, 200) ||
                    !between(l.opacity, 0, 100) ||
                    !between(l.x, 0, W) ||
                    !between(l.y, 0, H) ||
                    typeof l.visible !== 'boolean' ||
                    typeof l.flip !== 'boolean' ||
                    !['none', 'sepia', 'mono', 'blur', 'contrast', 'pixel'].includes(l.filter)
                )
                    return false;
                if (isMedia(l))
                    return (
                        typeof l.asset === 'string' &&
                        l.asset.startsWith(l.kind + '-') &&
                        Object.hasOwn(p.assets, l.asset)
                    );
                if (l.kind === 'model')
                    return (
                        typeof l.asset === 'string' &&
                        l.asset.startsWith('model-') &&
                        Object.hasOwn(p.assets, l.asset) &&
                        between(l.yaw, -180, 180) &&
                        between(l.pitch, -90, 90)
                    );
                if (['background', 'portrait', 'raster'].includes(l.kind))
                    return (
                        art.includes(l.asset) ||
                        (typeof l.asset === 'string' &&
                            l.asset.startsWith('img-') &&
                            Object.hasOwn(p.assets, l.asset))
                    );
                if (l.asset != null) return false;
                if (l.kind === 'caption')
                    return (
                        str(l.text, 2000) &&
                        between(l.size, 18, 88) &&
                        between(l.speed, 0, 240) &&
                        typeof l.color === 'string' &&
                        /^#[a-f0-9]{6}$/i.test(l.color)
                    );
                if (l.kind === 'dialogue' || l.kind === 'note')
                    return (
                        str(l.speaker, 40) && str(l.text, 180) && ['glass', 'paper', 'retro'].includes(l.box)
                    );
                return (
                    l.kind === 'dice' &&
                    !l.secret &&
                    str(l.text, 2000) &&
                    Number.isInteger(l.style) &&
                    between(l.style, 0, 9) &&
                    ['physical', 'text'].includes(l.display) &&
                    Array.isArray(l.dice) &&
                    l.dice.length <= 20 &&
                    l.dice.every(
                        (d) =>
                            d &&
                            Number.isInteger(d.sides) &&
                            between(d.sides, 2, 100) &&
                            Number.isInteger(d.value) &&
                            between(d.value, 1, d.sides),
                    )
                );
            }),
    );
}
export function releaseModels(cache, keep) {
    for (const [id, item] of cache ?? []) if (item !== keep?.get(id)) item.dispose?.();
}
export const src = (p, id) => (art.includes(id) ? '/image/theater/' + id + '.webp' : p.assets[id]);
export async function loadImages(project, reuse, repaint) {
    if (!valid(project)) throw new Error(labelText('專案格式或容量不符。'));
    const images = new Map();
    try {
        for (const id of [...art, ...Object.keys(project.assets)]) {
            if (reuse?.has(id)) {
                images.set(id, reuse.get(id));
                continue;
            }
            if (id.startsWith('video-') || id.startsWith('audio-')) {
                images.set(id, await loadMedia(project.assets[id], repaint));
                continue;
            }
            if (id.startsWith('model-')) {
                const { loadModel } = await import('./model.mjs');
                images.set(id, await loadModel(project.assets[id]));
                continue;
            }
            const im = new Image();
            im.src = src(project, id);
            await im.decode();
            if (im.width > 1600 || im.height > 1600) throw new Error(labelText('圖片尺寸超出限制。'));
            images.set(id, im);
        }
    } catch (error) {
        releaseModels(images, reuse);
        throw error;
    }
    return images;
}
const font = '"Microsoft JhengHei","PingFang TC",sans-serif';
function rounded(c, x, y, w, h, r, color, border) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fillStyle = color;
    c.fill();
    if (border) {
        c.strokeStyle = border;
        c.lineWidth = 1.4;
        c.stroke();
    }
}
function lines(c, text, w) {
    const list = [];
    let line = '';
    for (const ch of text) {
        if (ch === '\n' || c.measureText(line + ch).width > w) {
            list.push(line);
            line = '';
        }
        if (ch !== '\n') line += ch;
    }
    return [...list, line];
}
function writing(c, text, w, h, initial) {
    let size = initial,
        list;
    do {
        c.font = '500 ' + size + 'px ' + font;
        list = lines(c, text, w);
        if (list.length * size * 1.35 <= h) break;
        size -= 2;
    } while (size >= 18);
    const rows = Math.max(1, Math.floor(h / (size * 1.35)));
    for (let i = 0; i < Math.min(rows, list.length); i++) {
        const t = i === rows - 1 && list.length > rows ? list[i] + '…' : list[i];
        c.fillText(t, 0, size + i * size * 1.35, w);
    }
}
function dialogue(c, l, w, h) {
    const paper = l.box === 'paper',
        retro = l.box === 'retro',
        x = -w / 2,
        y = -h / 2;
    if (l.showBackground !== false)
        rounded(
            c,
            x,
            y,
            w,
            h,
            retro ? 0 : 13,
            paper ? '#f1e4d3f7' : retro ? '#100f13' : '#15111ee8',
            retro ? '#fff' : '#b39dc79c',
        );
    c.fillStyle = paper ? '#59324c' : '#c4a4ee';
    if (l.showBackground !== false) c.fillRect(x + 1, y + 16, 4, h - 32);
    c.font = 'bold 28px ' + font;
    if (l.speaker && l.showTitle !== false) {
        const label = Math.min(w - 70, c.measureText(l.speaker).width + 62);
        rounded(c, x + 30, y - 25, label, 48, 8, paper ? '#693752' : '#59417c', '#c9a6ed');
        c.fillStyle = 'white';
        c.fillText(l.speaker, x + 61, y + 8, label - 48);
        c.fillStyle = '#debbff';
        c.fillText('✧', x + 38, y + 8);
    }
    if (l.showBackground === false) {
        c.shadowColor = 'black';
        c.shadowBlur = 6;
    }
    c.fillStyle = paper && l.showBackground !== false ? '#291e20' : '#fffafc';
    c.translate(x + 38, y + 42);
    writing(c, l.text, w - 92, h - 52, 33);
}
function drawRoll(c, l, w, h, spin) {
    const count = l.display === 'physical' ? l.dice.length : 0;
    const text = !count || l.showText !== false;
    const top = l.showTitle === false ? 12 : 42;
    if (l.showBackground !== false) rounded(c, -w / 2, -h / 2, w, h, 18, '#191421ef', '#aa91be');
    else {
        c.shadowColor = 'black';
        c.shadowBlur = 6;
    }
    if (l.showTitle !== false) {
        c.font = 'bold 20px ' + font;
        c.fillStyle = '#c6a3ee';
        c.fillText(l.name, -w / 2 + 22, -h / 2 + 32, w - 44);
    }
    const cols = Math.min(count, 8);
    const rows = Math.ceil(count / 8);
    const room = h - top - (text ? 88 : 12);
    const d = Math.min(text ? 108 : 180, (w - 27) / Math.max(cols, 1), room / Math.max(rows, 1));
    const y = -h / 2 + top + (text ? 0 : (room - rows * d) / 2);
    for (let i = 0; i < count; i++) {
        const row = Math.floor(i / cols);
        const inRow = Math.min(cols, count - row * cols);
        drawDie(
            c,
            ((i % cols) - (inRow - 1) / 2) * d,
            y + (row + 0.5) * d,
            d * 0.48,
            l.dice[i].sides,
            l.dice[i].value,
            l.style,
            spin,
        );
    }
    if (!text) return;
    c.translate(-w / 2 + 22, y + 4 + rows * d);
    c.fillStyle = 'white';
    writing(c, l.text, w - 44, h - top - 18 - rows * d, 28);
}

function caption(c, l, w, h, time) {
    if (l.showBackground !== false) rounded(c, -w / 2, -h / 2, w, h, 10, '#100e1bdf');
    c.beginPath();
    c.rect(-w / 2 + 16, -h / 2, w - 32, h);
    c.clip();
    c.fillStyle = l.color;
    c.font = 'bold ' + l.size + 'px ' + font;
    c.textBaseline = 'middle';
    c.shadowColor = '#000';
    c.shadowBlur = 4;
    if (l.speed) {
        const text = l.text.replaceAll('\n', ' ');
        const track = w + c.measureText(text).width;
        c.fillText(text, w / 2 - 22 - ((time * l.speed + w - 44) % track), 0);
    } else {
        c.textAlign = 'center';
        const rows = lines(c, l.text, w - 50);
        const maxRows = Math.max(1, Math.floor((h - 12) / (l.size * 1.25)));
        const count = Math.min(maxRows, rows.length);
        for (let i = 0; i < count; i++)
            c.fillText(
                rows[i] + (i === count - 1 && rows.length > count ? '…' : ''),
                0,
                (i - (count - 1) / 2) * l.size * 1.25,
                w - 44,
            );
    }
}
function bounds(l, img, width, height) {
    if (l.kind === 'caption') return [width * 0.9, Math.ceil(l.size * 1.25 * (l.speed ? 1 : 2)) + 18];
    if (l.kind === 'video') {
        const fit = l.fill ? Math.max : Math.min;
        const factor = fit(width / img.width, height / img.height);
        return [img.width * factor, img.height * factor];
    }
    if (l.kind === 'dialogue') return [width - 104, Math.min(210, Math.round(height * 0.197))];
    if (l.kind === 'note') return [Math.min(450, width - 80), 240];
    if (l.kind === 'dice') return [520, 280];
    if (l.kind === 'raster') return [img.width, img.height];
    const scale =
        l.kind === 'background'
            ? Math.max(width / img.width, height / img.height)
            : Math.min(Math.min(680, width * 0.85) / img.width, Math.min(660, height * 0.95) / img.height);
    return [img.width * scale, img.height * scale];
}
const pixels = new WeakMap();
function pixelated(im) {
    if (!pixels.has(im) || im.tagName === 'VIDEO' || im.tagName === 'CANVAS') {
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(im.width / 9));
        cv.height = Math.max(1, Math.round(im.height / 9));
        cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
        pixels.set(im, cv);
    }
    return pixels.get(im);
}
export function paintLayer(c, l, images, spin, width, height, time = 0, voice = 0) {
    if (!l.visible || l.kind === 'audio') return;
    const resource = images.get(l.asset);
    const im = l.kind === 'model' ? resource.draw(l.yaw, l.pitch, l.motion ? time : 0, voice) : resource;
    const [w, h] = bounds(l, im, width, height);
    const box = geometry(l, width, height, w, h);
    const { a, b, c: shear, d, e, f } = box.matrix;
    c.save();
    c.transform(a, b, shear, d, e, f);
    if (voice) {
        c.translate(0, -voice * h * 0.035);
        c.shadowColor = '#c9acff';
        c.shadowBlur = 24 * voice;
    }
    c.globalAlpha = l.opacity / 100;
    c.globalCompositeOperation = l.blend || 'source-over';
    c.filter =
        { sepia: 'sepia(.8)', mono: 'grayscale(1)', blur: 'blur(4px)', contrast: 'contrast(1.4)' }[
            l.filter
        ] || 'none';
    drawDeformed(c, l, w, h, spin, (ctx) => {
        if (im) {
            ctx.imageSmoothingEnabled = l.filter !== 'pixel';
            ctx.drawImage(l.filter === 'pixel' ? pixelated(im) : im, -w / 2, -h / 2, w, h);
        } else if (l.kind === 'dice') drawRoll(ctx, l, w, h, spin);
        else if (l.kind === 'caption') caption(ctx, l, w, h, time);
        else dialogue(ctx, l, w, h);
    });
    c.restore();
    // Transparent pasted pixels must not block clicks on the layers underneath.
    if (l.kind === 'raster' || l.kind === 'portrait') {
        const contains = box.contains;
        box.contains = (x, y) => {
            if (!contains(x, y)) return false;
            const local = box.local(x, y);
            const px = (local.x / w + 0.5) * im.width;
            const py = (local.y / h + 0.5) * im.height;
            return opaque(im, px, py);
        };
    }
    return box;
}
let sampler;
function opaque(image, x, y) {
    if (!sampler) {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 1;
        sampler = cv.getContext('2d', { willReadFrequently: true });
    }
    sampler.clearRect(0, 0, 1, 1);
    sampler.drawImage(image, Math.floor(x), Math.floor(y), 1, 1, 0, 0, 1, 1);
    return sampler.getImageData(0, 0, 1, 1).data[3] > 5;
}
function effects(c, s, width, height) {
    const x = width / 2,
        y = height / 2;
    const g = c.createRadialGradient(x, y, Math.min(x, y) * 0.7, x, y, Math.hypot(x, y));
    g.addColorStop(0, 'transparent');
    g.addColorStop(1, 'rgba(10,5,23,' + s.shade / 100 + ')');
    c.fillStyle = g;
    c.fillRect(0, 0, width, height);
    if (s.tone !== 'none') {
        c.save();
        c.globalCompositeOperation = s.tone === 'mono' ? 'saturation' : 'source-over';
        c.fillStyle = { mono: '#777', dusk: '#9544cc33', gold: '#ffab4830', ice: '#4fbeff30' }[s.tone];
        c.fillRect(0, 0, width, height);
        c.restore();
    }
}
export function particles(c, s, time, width = c.canvas.width, height = c.canvas.height) {
    if (s.particle === 'none') return;
    const rain = s.particle === 'rain',
        snow = s.particle === 'snow',
        embers = s.particle === 'embers';
    for (let i = 0; i < (rain ? 100 : 45); i++) {
        const x = (i * 347 + Math.cos(i * 1.7) * 67 + Math.sin(time + i) * 7 + width) % width;
        const speed = rain ? 440 : snow ? 45 : embers ? -26 : -6,
            y = (((i * i * 21.7 + time * speed) % height) + height) % height;
        c.fillStyle = embers ? '#ffbd6bad' : '#f3e6ffa8';
        if (rain) {
            c.strokeStyle = '#d9eaff77';
            c.beginPath();
            c.moveTo(x, y);
            c.lineTo(x - 4, y + 18);
            c.stroke();
        } else if (!snow && !embers && i % 7 === 0) {
            c.font = '16px serif';
            c.fillText('✦', x, y);
        } else {
            c.beginPath();
            c.arc(x, y, ((i % 3) + 1) * (snow ? 1.6 : 0.75), 0, Math.PI * 2);
            c.fill();
        }
    }
}
// Cutouts from artwork stay below the scene colour treatment, like the original image.
export function isSceneImage(l) {
    return !!l.asset && l.kind !== 'audio' && (l.kind !== 'raster' || l.sceneImage === true);
}
export function render(
    canvas,
    s,
    images,
    { time = 0, mini = false, spin = 0, onTitle, green = false, voice = 0 } = {},
) {
    const [width, height] = dimensions(s);
    const scale = mini ? 0.225 : 1;
    const w = Math.round(width * scale),
        h = Math.round(height * scale);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const c = canvas.getContext('2d');
    c.setTransform(w / width, 0, 0, h / height, 0, 0);
    c.fillStyle = green ? '#00ff00' : '#211b2b';
    c.fillRect(0, 0, width, height);
    const lastImage = s.layers.findLastIndex((l) => l.visible && isSceneImage(l));
    if (lastImage === -1) effects(c, s, width, height);
    const boxes = s.layers.map((l, i) => {
        const box =
            mini && !l.asset
                ? null
                : paintLayer(
                      c,
                      l,
                      images,
                      spin,
                      width,
                      height,
                      time,
                      l.avatar && ['model', 'portrait'].includes(l.kind) ? voice : 0,
                  );
        if (i === lastImage) effects(c, s, width, height);
        return box;
    });
    if (!mini) {
        const rect = drawTitle(c, s, width, height, font);
        onTitle?.(rect);
    }
    particles(c, s, time, width, height);
    return boxes;
}
export const blob = (canvas, type = 'image/jpeg') =>
    new Promise((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(labelText('無法匯出圖片。')))), type, 0.89),
    );
