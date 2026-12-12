import { $, button, icon, node } from './ui.mjs';
import { labelText as t } from './locale.mjs';
import { names, src } from './scene.mjs';
import { frameBounds } from './layer-stack.mjs';

const alignments = [
    ['left', '靠左對齊'],
    ['centerX', '水平置中'],
    ['right', '靠右對齊'],
    ['top', '靠上對齊'],
    ['centerY', '垂直置中'],
    ['bottom', '靠下對齊'],
    ['spaceX', '水平等距分佈'],
    ['spaceY', '垂直等距分佈'],
];

export function alignmentItems(editor) {
    const items = editor.selectedLayers();
    const available = items.every((l) => !l.locked && l.visible && l.kind !== 'audio');
    return alignments.map(([key, label], i) => ({
        label,
        key,
        action: available && (i < 6 || items.length >= 3) ? () => editor.align(key) : null,
    }));
}

export function drawGroup(stage, selection, boxes) {
    const overlay = $('overlay');
    overlay.hidden = false;
    overlay.width = stage.width;
    overlay.height = stage.height;
    const ctx = overlay.getContext('2d');
    const pixel = stage.width / Math.max(1, stage.clientWidth);
    ctx.lineWidth = 1.5 * pixel;
    ctx.shadowColor = '#231033';
    ctx.shadowBlur = 3 * pixel;
    for (const i of selection.indices) {
        if (!boxes[i]) continue;
        const { left, right, top, bottom } = frameBounds(boxes[i]);
        ctx.strokeStyle = i === selection.active ? '#f3e9ff' : '#c9a6ff';
        ctx.setLineDash(i === selection.active ? [] : [5 * pixel, 3 * pixel]);
        ctx.strokeRect(left, top, right - left, bottom - top);
    }
}

function thumbnail(layer, project) {
    if (layer.asset && !['model', 'video', 'audio'].includes(layer.kind)) {
        const img = node('img');
        img.src = src(project, layer.asset);
        img.alt = '';
        img.draggable = false;
        return img;
    }
    const badge = node('span', undefined, 'swatch');
    badge.append(icon(layer.kind));
    return badge;
}

export function initLayerPanel(editor) {
    const { select, layers, selection, selectedLayers } = editor;
    const toggle = $('multiPick');
    let dragging,
        multiple = false;
    function endMultiple() {
        multiple = false;
        toggle.setAttribute('aria-pressed', 'false');
    }
    toggle.addEventListener('click', () => {
        if (multiple || selection().indices.length > 1) {
            endMultiple();
            select(selection().active);
        } else {
            multiple = true;
            toggle.setAttribute('aria-pressed', 'true');
            render();
        }
    });
    function render() {
        const { active, indices } = selection();
        const many = indices.length > 1;
        const locked = selectedLayers().some((item) => item.locked);
        toggle.disabled = layers().length < 2 && !multiple;
        toggle.textContent = t(multiple || many ? '結束多選' : '多選');
        toggle.setAttribute('aria-pressed', String(multiple || many));
        $('multiHint').hidden = !multiple || many;
        const rows = layers().map((l, i) => {
            const selected = indices.includes(i);
            const row = node('div', undefined, 'layer' + (selected ? ' selected' : ''));
            if (i === active) row.setAttribute('aria-current', 'true');
            row.draggable = !l.locked && !(selected && locked);
            row.addEventListener('contextmenu', (event) => editor.open(event, i));
            row.addEventListener('dragstart', (e) => {
                dragging = l;
                e.dataTransfer.setData('application/x-theater-layer', 'layer');
            });
            row.addEventListener('dragover', (e) => {
                if (dragging) e.preventDefault();
            });
            row.addEventListener('dragend', () => (dragging = null));
            row.addEventListener('drop', (e) => {
                e.preventDefault();
                const from = layers().indexOf(dragging);
                dragging = null;
                if (from === -1 || from === i) return;
                if (!selection().indices.includes(from)) select(from);
                editor.reorder(i);
            });
            const pick = button(
                '',
                (e) => select(i, { range: e.shiftKey, toggle: multiple || e.ctrlKey || e.metaKey }),
                'pick',
            );
            pick.setAttribute('aria-pressed', String(selected));
            pick.title = t('Ctrl / ⌘ 多選，Shift 連選');
            const grip = node('span', undefined, 'grip');
            grip.append(icon(selected && (multiple || many) ? 'check' : 'grip'));
            const title = node('span');
            title.append(
                node('strong', l.name),
                node('small', names[l.kind] + (l.locked ? ' · ' + t('已鎖定') : '')),
            );
            pick.append(thumbnail(l, editor.project()), title);
            const eye = button(
                '',
                () => editor.edit(l, { visible: !l.visible }),
                'icon bare',
                l.visible ? 'eye' : 'hidden',
            );
            eye.setAttribute('aria-label', t(l.visible ? '隱藏' : '顯示') + l.name);
            const more = button('', (e) => editor.open(e, i), 'icon bare', 'more');
            more.setAttribute('aria-label', t('管理') + l.name);
            row.append(grip, pick, eye, more);
            return row;
        });
        $('layerList').replaceChildren(...rows.reverse());
    }
    function groupProps(dest) {
        const items = selectedLayers();
        const locked = items.some((l) => l.locked);
        const heading = node('div', undefined, 'sectionhead');
        heading.append(
            node('h3', t('已選圖層') + ' · ' + items.length),
            button(t(locked ? '解除鎖定' : '鎖定圖層'), () => editor.editGroup({ locked: !locked }), 'bare'),
        );
        const controls = node('div', undefined, 'alignments');
        for (const { label, action, key } of alignmentItems(editor)) {
            const control = button(t(label), action, undefined, key);
            control.disabled = !action;
            control.dataset.align = key;
            controls.append(control);
        }
        const hint = locked
            ? '請先解除鎖定。'
            : items.some((l) => !l.visible)
              ? '顯示所選圖層後可對齊。'
              : '方向鍵微調，Shift 加快。分佈需選取至少三層。';
        dest.append(heading, controls, node('small', t(hint), 'groupHint'));
    }
    return { render, groupProps, endMultiple, picking: () => multiple };
}
