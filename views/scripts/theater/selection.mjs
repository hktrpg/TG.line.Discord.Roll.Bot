import { $, node, button } from './ui.mjs';
import { labelText as t } from './locale.mjs';
import { layer as makeLayer, paintLayer, isSceneImage, W, H } from './scene.mjs';

// Keep the original stage position, but transform and hit-test only the occupied pixels.
export function rasterPart(canvas, name, sources = []) {
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    let left = width,
        right = -1,
        top = height,
        bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (!data[(y * width + x) * 4 + 3]) continue;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = y;
        }
    }
    if (right < left) return null;
    const cropped = node('canvas');
    cropped.width = right - left + 1;
    cropped.height = bottom - top + 1;
    cropped.getContext('2d').drawImage(canvas, -left, -top);
    const dataUrl = cropped.toDataURL('image/webp', 0.95);
    if (!dataUrl.startsWith('data:image/webp;') || dataUrl.length > 3_000_000)
        throw new Error(t('圖片格式不支援或超過專案容量。'));
    const layer = makeLayer('raster', {
        asset: 'img-' + crypto.randomUUID(),
        x: ((left + cropped.width / 2) * W) / width,
        y: ((top + cropped.height / 2) * H) / height,
    });
    if (name) layer.name = name;
    if (sources.some(isSceneImage)) layer.sceneImage = true;
    if (sources.length === 1 && sources[0].blend) layer.blend = sources[0].blend;
    return { layer, data: dataUrl };
}

export function createSelection(stage, point, insertParts, beforeSelect) {
    const overlay = $('overlay');
    let area, saved, start, moving, mode;
    const canvas = () => {
        const cv = node('canvas');
        cv.width = stage.width;
        cv.height = stage.height;
        return cv;
    };
    const strip = $('toolStrip');
    const close = () => {
        area = start = moving = mode = null;
        stage.style.cursor = '';
        strip.hidden = true;
        overlay.hidden = true;
    };
    function path() {
        const trace = new Path2D();
        if (area.inverse) trace.rect(0, 0, stage.width, stage.height);
        trace.moveTo(...area.points[0]);
        for (const [x, y] of area.points.slice(1)) trace.lineTo(x, y);
        trace.closePath();
        return trace;
    }
    function outline() {
        overlay.hidden = false;
        overlay.width = stage.width;
        overlay.height = stage.height;
        if (!area) return;
        const ctx = overlay.getContext('2d');
        const shape = path();
        ctx.lineWidth = Math.max(1, stage.width / stage.clientWidth);
        ctx.strokeStyle = '#19131f';
        ctx.stroke(shape);
        ctx.setLineDash([7, 7]);
        ctx.strokeStyle = '#fff';
        ctx.stroke(shape);
        ctx.fillStyle = '#d9c1ff';
        if (mode === 'path' || mode === 'transform') {
            for (const [x, y] of area.points) ctx.fillRect(x - 6, y - 6, 12, 12);
        }
    }
    function begin(next = 'rect') {
        beforeSelect();
        mode = next;
        if (mode === 'rect') area = null;
        stage.style.cursor = mode === 'rect' ? 'crosshair' : 'move';
        strip.hidden = false;
        const text = {
            rect: '拖曳建立選區',
            path: '拖曳路徑節點',
            move: '拖曳移動選區',
            transform: '拖曳角落縮放選區',
        };
        const color = node('input');
        color.type = 'color';
        color.id = 'selectionColor';
        color.value = $('selectionColor')?.value || '#c6abff';
        color.setAttribute('aria-label', t('填色'));
        strip.replaceChildren(node('span', t(text[mode])), color, button(t('取消選取'), close, 'bare'));
        outline();
    }
    function down(event) {
        if (!mode) return false;
        start = point(event);
        if (area) {
            const [x, y] = start;
            const index = area.points.findIndex(([a, b]) => Math.hypot(x - a, y - b) < 24);
            moving = { points: structuredClone(area.points), index: mode === 'move' ? -1 : index };
        }
        stage.setPointerCapture(event.pointerId);
        return true;
    }
    function move(event) {
        if (!start) return;
        const [x, y] = point(event);
        const [a, b] = start;
        if (moving?.index >= 0 && mode === 'transform') {
            const [cx, cy] = moving.points[(moving.index + 2) % 4];
            const scaleX = a === cx ? 1 : (x - cx) / (a - cx);
            const scaleY = b === cy ? 1 : (y - cy) / (b - cy);
            area.points = moving.points.map(([u, v]) => [cx + (u - cx) * scaleX, cy + (v - cy) * scaleY]);
        } else if (moving) {
            area.points = moving.points.map(([u, v], i) =>
                moving.index < 0 || moving.index === i ? [u + x - a, v + y - b] : [u, v],
            );
        } else {
            area = {
                points: [
                    [a, b],
                    [x, b],
                    [x, y],
                    [a, y],
                ],
                feather: 0,
                inverse: false,
            };
        }
        outline();
    }
    function end() {
        if (!start) return;
        start = moving = null;
        if (area && mode === 'rect') {
            const [[x, y], , [endX, endY]] = area.points;
            if (Math.abs(x - endX) < 1 || Math.abs(y - endY) < 1) {
                area = null;
                outline();
                return;
            }
            begin('move');
        }
    }
    function resize(factor) {
        const center = [0, 1].map((k) => area.points.reduce((sum, p) => sum + p[k], 0) / area.points.length);
        area.points = area.points.map((p) => p.map((v, i) => center[i] + (v - center[i]) * factor));
        outline();
    }
    async function pixels(operation, layer, images) {
        const mask = canvas(),
            ctx = mask.getContext('2d');
        ctx.fillStyle = ctx.strokeStyle = $('selectionColor').value;
        ctx.filter = 'blur(' + area.feather + 'px)';
        if (operation === 'stroke') {
            ctx.lineWidth = 5;
            ctx.stroke(path());
        } else ctx.fill(path(), 'evenodd');
        if (operation === 'fill' || operation === 'stroke') {
            const part = rasterPart(mask);
            if (!part) throw new Error(t('選區沒有可用像素。'));
            return insertParts([part]);
        }
        const source = canvas(),
            paint = source.getContext('2d');
        paintLayer(paint, { ...layer, blend: 'source-over' }, images, 0, source.width, source.height);
        ctx.filter = 'none';
        ctx.globalCompositeOperation = 'source-in';
        ctx.drawImage(source, 0, 0);
        const part = rasterPart(mask, null, [layer]);
        if (!part) throw new Error(t('選區沒有可用像素。'));
        if (operation === 'copy') return insertParts([part]);
        if (operation === 'clipboard') return part;
        // Use the selection mask itself, not the opacity of the selected pixels.
        paint.globalCompositeOperation = 'destination-out';
        paint.filter = 'blur(' + area.feather + 'px)';
        paint.fill(path(), 'evenodd');
        const remainder = rasterPart(source, layer.name, [layer]);
        const parts = remainder ? [remainder] : [];
        if (operation === 'cut') parts.push(part);
        await insertParts(parts, 1);
        return part;
    }
    function options(layer, images) {
        const visible = layer?.visible && layer.opacity > 0;
        return [
            ['矩形選取', () => begin()],
            ['取消選取', area && close, 'Ctrl+D'],
            [
                '反向選取',
                area &&
                    (() => {
                        area.inverse = !area.inverse;
                        outline();
                    }),
            ],
            [
                '修改選區',
                area && [
                    ['擴張', () => resize(1.1)],
                    ['收縮', () => resize(0.9)],
                ],
            ],
            [
                '調整邊緣',
                area &&
                    [0, 3, 8, 16].map((px) => [
                        t('羽化') + ' ' + px + ' px',
                        () => {
                            area.feather = px;
                        },
                        '',
                        area.feather === px,
                    ]),
            ],
            [
                '儲存選區',
                area &&
                    (() => {
                        saved = structuredClone(area);
                    }),
            ],
            [
                '載入選區',
                saved &&
                    (() => {
                        area = structuredClone(saved);
                        begin('move');
                    }),
            ],
            ['建立工作路徑', area && (() => begin('path'))],
            ['變形選區', area && (() => begin('transform'))],
            null,
            ['透過拷貝的圖層', area && visible && (() => pixels('copy', layer, images))],
            ['透過剪下的圖層', area && visible && !layer.locked && (() => pixels('cut', layer, images))],
            ['填色', area && (() => pixels('fill'))],
            ['描邊', area && (() => pixels('stroke'))],
        ];
    }
    return {
        close,
        down,
        move,
        end,
        options,
        pixels,
        get hasArea() {
            return Boolean(area);
        },
        get active() {
            return Boolean(mode);
        },
        reset() {
            close();
            saved = null;
        },
    };
}
