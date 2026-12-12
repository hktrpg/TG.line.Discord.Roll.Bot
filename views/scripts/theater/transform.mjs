import { labelText as t } from './locale.mjs';
import { $, button, node } from './ui.mjs';
import { transformDefaults } from './geometry.mjs';
import { W, H } from './scene.mjs';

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

const valueOf = (layer, key) => layer[key] ?? transformDefaults[key];

function bounded(key, value) {
    if (key === 'x' || key === 'y') return clamp(value, 0, key === 'x' ? W : H);
    return clamp(Math.round(value), sliders[key][1], sliders[key][2]);
}

// Project the drag onto the diagonal so the opposite corner stays put even after rotation.
export function cornerScale(center, anchor, corner, dx, dy, initial) {
    const vx = corner.x - anchor.x,
        vy = corner.y - anchor.y;
    const factor = 1 + (dx * vx + dy * vy) / Math.max(1, vx * vx + vy * vy);
    const scale = bounded('scale', initial * factor);
    return {
        scale,
        x: anchor.x + ((center.x - anchor.x) * scale) / initial,
        y: anchor.y + ((center.y - anchor.y) * scale) / initial,
    };
}

export function createTransform(editor, done) {
    const { chosen, box, point, edit, edits, changed, finishEdit, stop } = editor;
    const stage = $('stage'),
        bar = $('toolStrip'),
        overlay = $('overlay');
    let repeat, tool, gesture;
    function close() {
        if (!tool) return;
        const { layer, original, keys } = tool;
        const delta = [...keys]
            .map((key) => [key, valueOf(layer, key) - valueOf(original, key)])
            .filter(([, change]) => change);
        if (delta.length > 0) {
            repeat = (l) =>
                Object.fromEntries(
                    delta.map(([key, change]) => {
                        const value = valueOf(l, key) + change;
                        return [key, key === 'rotation' ? angle(value) : bounded(key, value)];
                    }),
                );
        }
        finishEdit(tool);
        tool = gesture = null;
        overlay.hidden = bar.hidden = true;
        stage.style.cursor = '';
    }
    function cancel() {
        if (!tool) return;
        const { layer, original, keys } = tool;
        for (const key of keys) {
            if (Object.hasOwn(original, key)) layer[key] = original[key];
            else delete layer[key];
        }
        close();
        changed();
        editor.props();
    }
    function accept() {
        close();
        editor.props();
    }
    document.addEventListener(
        'pointerdown',
        (event) => {
            if (tool && (event.button === 2 || !event.target.closest('#stage, #toolStrip'))) close();
        },
        true,
    );
    function transform(fn) {
        const layer = chosen();
        if (!layer || layer.locked) return;
        done();
        repeat = fn;
        edit(layer, fn(layer));
    }
    function handles(frame) {
        const radius = (5 * stage.width) / stage.clientWidth;
        const corners = [frame.edge(-1, 0), frame.edge(1, 0), frame.edge(1, 1), frame.edge(-1, 1)];
        const top = frame.edge(0, 0),
            bottom = frame.edge(0, 1);
        const dx = top.x - bottom.x,
            dy = top.y - bottom.y;
        const offset = (5 * radius) / Math.hypot(dx, dy);
        return { radius, corners, top, knob: { x: top.x + offset * dx, y: top.y + offset * dy } };
    }
    function outline() {
        if (!tool) return;
        const frame = box();
        if (!frame) return done();
        overlay.hidden = false;
        overlay.width = stage.width;
        overlay.height = stage.height;
        const ctx = overlay.getContext('2d');
        const { radius, corners, top, knob } = handles(frame);
        ctx.strokeStyle = '#f8edff';
        ctx.lineWidth = radius / 4;
        ctx.shadowColor = '#24132f';
        ctx.shadowBlur = 3;
        ctx.fillStyle = '#ae83ff';
        ctx.beginPath();
        for (const side of [0, 1]) {
            for (let i = 0; i <= 24; i++) {
                const p = frame.edge((side ? -1 : 1) * (i / 12 - 1), side);
                ctx.lineTo(p.x, p.y);
            }
        }
        ctx.closePath();
        ctx.stroke();
        if (tool.key === 'free') {
            ctx.beginPath();
            ctx.moveTo(top.x, top.y);
            ctx.lineTo(knob.x, knob.y);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(knob.x, knob.y, radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
        for (const p of corners) {
            ctx.fillRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
            ctx.strokeRect(p.x - radius, p.y - radius, radius * 2, radius * 2);
        }
    }
    function adjust(values) {
        const { layer, original, keys } = tool;
        let dirty = false;
        for (const [key, value] of Object.entries(values)) {
            const next = bounded(key, value);
            if (next === valueOf(layer, key)) continue;
            keys.add(key);
            edits.before(tool, () => [...keys].every((k) => valueOf(layer, k) === valueOf(original, k)));
            layer[key] = next;
            dirty = true;
            const input = bar.querySelector('[name="' + key + '"]');
            if (input) {
                input.value = next;
                input.nextSibling.textContent = next;
            }
        }
        if (dirty) changed();
    }
    function startTool(key) {
        done();
        stop();
        if (!chosen()?.visible || chosen().locked) return;
        tool = { key, layer: chosen(), original: { ...chosen() }, keys: new Set() };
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
            input.value = valueOf(chosen(), prop);
            input.addEventListener('input', () => adjust({ [prop]: Number(input.value) }));
            input.addEventListener('change', editor.props);
            label.append(input, node('output', input.value));
            bar.append(label);
        }
        bar.append(button(t('取消'), cancel, 'bare'), button(t('完成'), accept, 'bare'));
        if (key === 'free') bar.append(node('small', t('拖移圖層 · 拉角縮放 · 拉圓點旋轉')));
        outline();
    }
    function down(event) {
        if (!tool) return false;
        const [x, y] = point(event);
        const frame = box(),
            center = frame.project(0, 0);
        let prop = tool.key,
            anchor,
            corner;
        if (prop === 'free') {
            const { radius, corners, knob } = handles(frame);
            const near = (p) => Math.hypot(x - p.x, y - p.y) <= radius * 2.4;
            const i = corners.findIndex(near);
            if (near(knob) || event.shiftKey) prop = 'rotation';
            else if (i !== -1) {
                prop = 'scale';
                corner = corners[i];
                anchor = corners[(i + 2) % 4];
            } else prop = 'move';
        }
        gesture = { prop, center, x, y, anchor, corner, value: valueOf(chosen(), prop) };
        stage.setPointerCapture(event.pointerId);
        return true;
    }
    function move(event) {
        if (!gesture) return;
        const [x, y] = point(event);
        const { prop, center, x: a, y: b, value, anchor, corner } = gesture;
        const { x: cx, y: cy } = center;
        if (prop === 'move' || anchor) {
            const next = anchor
                ? cornerScale(center, anchor, corner, x - a, y - b, value)
                : { x: cx + x - a, y: cy + y - b };
            return adjust({ ...next, x: (next.x * W) / stage.width, y: (next.y * H) / stage.height });
        }
        let next = value + (x - a) / 4;
        if (prop === 'scale')
            next = (value * Math.hypot(x - cx, y - cy)) / Math.max(1, Math.hypot(a - cx, b - cy));
        if (prop === 'rotation')
            next = angle(value + ((Math.atan2(y - cy, x - cx) - Math.atan2(b - cy, a - cx)) * 180) / Math.PI);
        if (prop === 'warp' || prop === 'distort') next = value + (y - b) / 4;
        adjust({ [prop]: next });
    }
    function end() {
        gesture = null;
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
        cancel,
        options: transformOptions,
        free: () => startTool('free'),
        again: () => {
            if (repeat) transform(repeat);
        },
        refresh() {
            if (tool && (chosen() !== tool.layer || chosen().locked || !chosen().visible)) close();
            if (tool) outline();
        },
    };
}
