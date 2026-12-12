import { W, H } from './scene.mjs';

// Editor-only values. Indices follow the scene's bottom-to-top order, regardless of click order.
export function layerSelection(active, indices = active < 0 ? [] : [active], anchor = active) {
    return { active, indices, anchor };
}
export function pickLayer(selection, index, { range = false, toggle = false } = {}) {
    const { indices, active, anchor } = selection;
    if (range && anchor >= 0) {
        const first = Math.min(anchor, index);
        const span = Array.from({ length: Math.abs(anchor - index) + 1 }, (_, i) => first + i);
        return layerSelection(index, span, anchor);
    }
    if (!toggle) return layerSelection(index);
    if (!indices.includes(index))
        return layerSelection(
            index,
            [...indices, index].sort((a, b) => a - b),
        );
    if (indices.length === 1) return selection;
    const next = indices.filter((i) => i !== index);
    return layerSelection(index === active ? next.at(-1) : active, next);
}

export function reorderStack(layers, selection, target) {
    const { indices, active, anchor } = selection;
    const group = indices.map((i) => layers[i]);
    if (group.length === 0 || group.some((l) => l.locked) || indices.includes(target)) return null;
    const rest = layers.filter((_, i) => !indices.includes(i));
    const first = indices[0],
        last = indices.at(-1);
    const slots = { front: rest.length, back: 0, up: last + 2 - group.length, down: first - 1 };
    if (!Object.hasOwn(slots, target) && !layers[target]) return null;
    const slot = slots[target] ?? rest.indexOf(layers[target]) + (target > active ? 1 : 0);
    if (slot < 0 || slot > rest.length) return null;
    rest.splice(slot, 0, ...group);
    if (rest.every((l, i) => l === layers[i])) return null;
    return {
        layers: rest,
        selection: layerSelection(
            rest.indexOf(layers[active]),
            group.map((_, i) => slot + i),
            rest.indexOf(layers[anchor]),
        ),
    };
}

export function positions(layers) {
    return layers.map((layer) => ({ layer, x: layer.x, y: layer.y }));
}

// Clamp a single translation for the entire group so members never pile up at a stage edge.
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
export function translated(points, dx, dy) {
    const xs = points.map((p) => p.x),
        ys = points.map((p) => p.y);
    const x = clamp(dx, -Math.min(...xs), W - Math.max(...xs));
    const y = clamp(dy, -Math.min(...ys), H - Math.max(...ys));
    return points.map((p) => ({ layer: p.layer, x: p.x + x, y: p.y + y }));
}

export function frameBounds(frame) {
    const xs = [],
        ys = [];
    for (const side of [0, 1]) {
        for (let i = 0; i <= 32; i++) {
            const { x, y } = frame.edge(i / 16 - 1, side);
            xs.push(x);
            ys.push(y);
        }
    }
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

export function aligned(items, action, width, height) {
    if (items.length === 0 || items.some(({ layer, frame }) => layer.locked || !frame)) return [];
    const horizontal = ['left', 'centerX', 'right', 'spaceX'].includes(action);
    const [axis, start, end, length, units] = horizontal
        ? ['x', 'left', 'right', width, W]
        : ['y', 'top', 'bottom', height, H];
    const boxes = items.map(({ layer, frame }) => {
        const bounds = frameBounds(frame);
        const min = bounds[start],
            max = bounds[end];
        return { layer, min, max, center: (min + max) / 2 };
    });
    const spacing = action === 'spaceX' || action === 'spaceY';
    if (spacing) {
        if (boxes.length < 3) return [];
        boxes.sort((a, b) => a.center - b.center);
    }
    const low = boxes.length === 1 ? 0 : Math.min(...boxes.map((b) => b.min));
    const high = boxes.length === 1 ? length : Math.max(...boxes.map((b) => b.max));
    return boxes.map(({ layer, min, max, center }, i) => {
        let offset;
        if (spacing) {
            const first = boxes[0].center;
            offset = first + ((boxes.at(-1).center - first) * i) / (boxes.length - 1) - center;
        } else if (action === start) offset = low - min;
        else if (action === end) offset = high - max;
        else offset = (low + high) / 2 - center;
        return {
            layer,
            x: layer.x,
            y: layer.y,
            [axis]: clamp(layer[axis] + (offset * units) / length, 0, units),
        };
    });
}

export function clipboardLayers(parts, existing) {
    const assets = {},
        assigned = new Map();
    const items = parts.map(({ layer, data }) => {
        const item = structuredClone(layer);
        if (data) {
            const id = item.asset;
            if (!assigned.has(id)) {
                const collision = existing[id] && existing[id] !== data;
                assigned.set(id, collision ? id.split('-')[0] + '-' + crypto.randomUUID() : id);
            }
            item.asset = assigned.get(id);
            assets[item.asset] = data;
        }
        return item;
    });
    return { items, assets };
}
