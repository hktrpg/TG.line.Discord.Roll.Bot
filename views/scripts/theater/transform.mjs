import { labelText as t } from './locale.mjs';
import { $, button, node } from './ui.mjs';
import { transformDefaults } from './geometry.mjs';

const sliders = {
    scale: ['縮放', 20, 200],
    rotation: ['旋轉', -180, 180],
    skew: ['傾斜', -60, 60],
    distort: ['扭曲', -60, 60],
    perspective: ['透視', -60, 60],
    warp: ['彎曲', -60, 60],
};
const angle = (degrees) => ((degrees + 540) % 360) - 180;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

export function createTransform(editor, done) {
    const { chosen, box, point, edit, edits, changed, finishEdit, stop } = editor;
    const stage = $('stage'),
        bar = $('toolStrip'),
        overlay = $('overlay');
    let repeat, tool, gesture;
    function close() {
        tool = gesture = null;
        overlay.hidden = bar.hidden = true;
        stage.style.cursor = '';
    }
    function transform(fn) {
        const layer = chosen();
        if (!layer || layer.locked) return;
        done();
        repeat = fn;
        edit(layer, fn(layer));
    }
    function outline() {
        if (!tool) return;
        const frame = box();
        if (!frame) return done();
        overlay.hidden = false;
        overlay.width = stage.width;
        overlay.height = stage.height;
        const ctx = overlay.getContext('2d');
        const radius = (5 * stage.width) / stage.clientWidth;
        ctx.strokeStyle = '#f8edff';
        ctx.lineWidth = radius / 4;
        ctx.shadowColor = '#24132f';
        ctx.shadowBlur = 3;
        ctx.fillStyle = '#ae83ff';
        const w = frame.w / 2,
            h = frame.h / 2;
        const corners = [
            [-w, -h],
            [w, -h],
            [w, h],
            [-w, h],
        ].map(([x, y]) => frame.project(x, y));
        ctx.beginPath();
        for (const p of corners) ctx.lineTo(p.x, p.y);
        ctx.closePath();
        ctx.stroke();
        for (const p of corners) {
            ctx.fillRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
            ctx.strokeRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
        }
    }
    function adjust(key, value, group) {
        const l = chosen();
        const [, low, high] = sliders[key];
        const start = l[key] ?? transformDefaults[key];
        const next = clamp(Math.round(value), low, high);
        if (next === start) return;
        edits.before(group, () => (l[key] ?? transformDefaults[key]) === start);
        l[key] = next;
        changed();
        const input = bar.querySelector('[name="' + key + '"]');
        input.value = next;
        input.nextSibling.textContent = next;
    }
    function remember(key, from) {
        const delta = chosen()[key] - from;
        if (!Number.isFinite(delta) || !delta) return;
        const [, low, high] = sliders[key];
        repeat = (l) => {
            const value = (l[key] ?? transformDefaults[key]) + delta;
            return { [key]: key === 'rotation' ? angle(value) : clamp(value, low, high) };
        };
    }
    function startTool(key) {
        done();
        stop();
        if (!chosen()?.visible || chosen().locked) return;
        tool = key;
        stage.style.cursor = 'move';
        bar.hidden = false;
        bar.replaceChildren();
        for (const prop of key === 'free' ? ['scale', 'rotation'] : [key]) {
            const [name, low, high] = sliders[prop];
            const input = node('input'),
                label = node('label', t(name));
            input.type = 'range';
            input.name = prop;
            input.min = low;
            input.max = high;
            input.value = chosen()[prop] ?? transformDefaults[prop];
            let initial = Number(input.value);
            input.addEventListener('input', () => adjust(prop, Number(input.value), input));
            input.addEventListener('change', () => {
                finishEdit(input);
                remember(prop, initial);
                initial = Number(input.value);
            });
            label.append(input, node('output', input.value));
            bar.append(label);
        }
        bar.append(
            button(
                t('完成'),
                () => {
                    done();
                    editor.props();
                },
                'bare',
            ),
        );
        outline();
    }
    function down(event) {
        if (!tool) return false;
        const [x, y] = point(event);
        const { x: cx, y: cy } = box().project(0, 0);
        const prop = tool === 'free' ? (event.shiftKey ? 'rotation' : 'scale') : tool;
        gesture = { prop, cx, cy, x, y, value: chosen()[prop] ?? transformDefaults[prop] };
        stage.setPointerCapture(event.pointerId);
        return true;
    }
    function move(event) {
        if (!gesture) return;
        const [x, y] = point(event);
        const { prop, cx, cy, x: a, y: b, value } = gesture;
        let next = value + (x - a) / 4;
        if (prop === 'scale')
            next = (value * Math.hypot(x - cx, y - cy)) / Math.max(1, Math.hypot(a - cx, b - cy));
        if (prop === 'rotation')
            next = angle(value + ((Math.atan2(y - cy, x - cx) - Math.atan2(b - cy, a - cx)) * 180) / Math.PI);
        if (prop === 'warp' || prop === 'distort') next = value + (y - b) / 4;
        adjust(prop, next, gesture);
    }
    function end() {
        if (!gesture) return;
        remember(gesture.prop, gesture.value);
        finishEdit(gesture);
        gesture = null;
        editor.props();
    }
    function transformOptions() {
        return [
            ['再次變形', repeat && (() => transform(repeat)), 'Ctrl+Alt+Shift+T'],
            ...Object.entries(sliders).map(([key, [label]]) => [label, () => startTool(key)]),
            null,
            ...[90, -90, 180].map((n) => [
                t('旋轉') + ' ' + Math.abs(n) + '°' + (n === 180 ? '' : n > 0 ? ' ↻' : ' ↺'),
                () => transform((l) => ({ rotation: angle((l.rotation || 0) + n) })),
            ]),
            ['水平翻轉', () => transform((l) => ({ flip: !l.flip }))],
            ['垂直翻轉', () => transform((l) => ({ flipY: !l.flipY }))],
            ['重設變形', () => transform(() => transformDefaults)],
        ];
    }
    return {
        get active() {
            return Boolean(tool);
        },
        down,
        move,
        end,
        close,
        options: transformOptions,
        free: () => startTool('free'),
        again: () => {
            if (repeat) transform(repeat);
        },
        refresh() {
            if (tool && chosen()?.locked) close();
            if (tool) outline();
        },
    };
}
