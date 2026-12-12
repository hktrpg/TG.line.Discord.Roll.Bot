import { labelText, localizePage } from './locale.mjs';
import { $, icon, button, node, run, toast, reduced, download } from './ui.mjs';
import {
    W,
    H,
    layer,
    scene,
    example,
    render,
    paintLayer,
    valid,
    loadImages,
    releaseModels,
} from './scene.mjs';
import { initScript } from './script.mjs';
import { initSceneLibrary, sceneFile } from './scene-library.mjs';
import { createHistory } from './history.mjs';
import { openStore } from './storage.mjs';
import { initAccount } from './account.mjs';
import {
    layerSelection,
    pickLayer,
    reorderStack,
    positions,
    translated,
    aligned,
    clipboardLayers,
} from './layer-stack.mjs';
import { initLayerPanel, drawGroup } from './layer-panel.mjs';
import { rasterPart } from './selection.mjs';
import { initLayerTools, blendNames } from './layer-tools.mjs';
import { initTitles } from './title.mjs';
import { formats, blends } from './geometry.mjs';
import { initRoll } from './roll.mjs';
import { initShare } from './share.mjs';
import { initImports, imageData, captionLayer } from './imports.mjs';
import { initLive } from './live.mjs';
import { isMedia, pauseMedia } from './media.mjs';
import { mediaControls } from './media-controls.mjs';
import { audience } from './player.mjs';

localizePage(document.documentElement);
for (const el of document.querySelectorAll('[data-i]')) el.replaceWith(icon(el.dataset.i));
for (const b of document.querySelectorAll('[data-close]'))
    b.addEventListener('click', () => b.closest('dialog').close());
let project,
    images,
    store,
    idx = 0,
    selected = layerSelection(-1),
    drag,
    boxes = [],
    titleRect,
    pickedLayer,
    timer,
    playing = false,
    raf,
    lastPaint,
    frameOptions = {},
    spinUntil = 0;
let tools,
    live,
    imports,
    propEvents,
    panel,
    refreshTitles,
    refreshScript,
    rollUI,
    authorVersion = 0,
    saveTimer,
    chain = Promise.resolve(),
    dirty = false,
    loading = false;
const stage = $('stage'),
    current = () => project.scenes[idx],
    layers = () => current().layers,
    chosen = () => layers()[selected.active],
    selectedLayers = () => selected.indices.map((i) => layers()[i]),
    rollLayer = () => (selected.indices.length === 1 ? chosen() : undefined);
const bound = (n, max) => Math.max(0, Math.min(n, max));
const padded = (n) => String(n).padStart(2, '0');
function status(text) {
    $('saved').lastElementChild.textContent = text;
}
function save() {
    clearTimeout(saveTimer);
    const version = authorVersion;
    chain = chain
        .then(async () => {
            if (version !== authorVersion || !dirty) return;
            if (!store) throw new Error(labelText('瀏覽器儲存不可用，請匯出專案。'));
            if (!valid(project)) throw new Error(labelText('專案格式無效。'));
            await store.save(structuredClone(project));
            if (version === authorVersion) {
                status(labelText('已自動儲存'));
                dirty = false;
            }
        })
        .catch((error) => {
            status(labelText('儲存失敗'));
            toast(error.message);
        });
    return chain;
}
// Image data URLs are immutable. Copy the asset map and share its strings across edits.
const edits = createHistory(() => ({
    draft: { ...project, scenes: structuredClone(project.scenes), assets: { ...project.assets } },
    idx,
    selected,
}));
function historyButtons() {
    $('undo').disabled = loading || !edits.canUndo;
    $('redo').disabled = loading || !edits.canRedo;
}
function finishEdit(key) {
    edits.finish(key);
    historyButtons();
}
async function restoreEdit(redo) {
    if (loading || drag || document.querySelector('dialog[open]:not(#show)')) return;
    tools?.done();
    loading = true;
    $('studio').inert = true;
    stop();
    try {
        await edits.restore(
            redo,
            (state) => loadImages(state.draft, images, startAnim),
            (state, cache) => {
                project = state.draft;
                releaseModels(images, cache);
                images = cache;
                idx = state.idx;
                selected = state.selected;
                panel.endMultiple();
                spinUntil = 0;
                rollUI?.reset();
                update();
                changed();
            },
        );
    } finally {
        loading = false;
        $('studio').inert = false;
        historyButtons();
    }
}
function historyControls() {
    for (const action of ['undo', 'redo']) {
        const control = $(action);
        control.title = control.getAttribute('aria-label');
        control.addEventListener(
            'click',
            run(() => restoreEdit(action === 'redo')),
        );
    }
    document.addEventListener(
        'keydown',
        run((event) => {
            if (
                event.defaultPrevented ||
                event.isComposing ||
                event.keyCode === 229 ||
                event.altKey ||
                !(event.ctrlKey || event.metaKey) ||
                document.querySelector('dialog[open]:not(#show)')
            )
                return;
            const el = event.target;
            if (el.isContentEditable || el.closest?.('textarea, input:not([type="range"])')) return;
            const key = event.key.toLowerCase();
            if (key !== 'z' && !(key === 'y' && !event.shiftKey)) return;
            event.preventDefault();
            return restoreEdit(key === 'y' || event.shiftKey);
        }),
    );
    historyButtons();
}
function changed() {
    historyButtons();
    dirty = true;
    authorVersion++;
    status(labelText('儲存中'));
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 300);
    paint();
    const cv = $('timeline').children[idx]?.querySelector('canvas');
    if (cv) render(cv, current(), images, { mini: true });
}
function moving() {
    return (
        playing ||
        live?.active() ||
        layers().some(
            (l) =>
                l.visible &&
                ((l.kind === 'video' && !images.get(l.asset).paused) ||
                    (!reduced.matches &&
                        ((l.kind === 'caption' && l.speed) ||
                            (l.kind === 'model' && l.motion && images.get(l.asset).animated)))),
        )
    );
}
function paint(time = !reduced.matches && moving() ? performance.now() / 1000 : 0) {
    const t = reduced.matches ? 0 : Math.max(0, (spinUntil - performance.now()) / 650);
    frameOptions = { time, spin: t * t * 6.28, voice: live?.voice.sample() || 0 };
    boxes = render(stage, current(), images, {
        ...frameOptions,
        onTitle: (rect) => {
            titleRect = rect;
        },
    });
    live?.frame(current(), images, frameOptions, stage);
    if (moving()) startAnim();
    $('stageFrame').style.setProperty('--aspect', stage.width / stage.height);
    tools?.refresh();
    if (!playing && selected.indices.length > 1) drawGroup(stage, selected, boxes);
}
function animate(now) {
    if (!moving() && now >= spinUntil) {
        paint();
        raf = null;
        return;
    }
    if (!lastPaint || now - lastPaint > 40) {
        paint(reduced.matches ? 0 : now / 1000);
        lastPaint = now;
    }
    raf = requestAnimationFrame(animate);
}
function startAnim() {
    if (!raf) raf = requestAnimationFrame(animate);
}
function tab(name) {
    for (const b of document.querySelectorAll('[data-tab]')) {
        const active = b.dataset.tab === name;
        b.setAttribute('aria-pressed', active);
        $(b.dataset.tab).hidden = !active;
    }
}
function menu(title, options) {
    $('menuTitle').textContent = title;
    $('options').replaceChildren(
        ...options.map(([txt, cb]) =>
            button(
                txt,
                run(async () => {
                    $('menu').close();
                    await cb();
                }),
            ),
        ),
    );
    $('menu').showModal();
}
function rename(o) {
    const name = prompt(labelText('名稱'), o.name)?.trim();
    if (!name) return;
    if (o.name === name.slice(0, 60)) return;
    edits.before();
    o.name = name.slice(0, 60);
    update();
    changed();
}
function move(list, from, to) {
    to = bound(to, list.length - 1);
    list.splice(to, 0, list.splice(from, 1)[0]);
    return to;
}
function newScene(duplicate = false) {
    if (project.scenes.length >= 32) return toast(labelText('最多 32 幕。'));
    const s = duplicate ? structuredClone(current()) : scene(labelText('新場景'));
    if (duplicate) s.name = s.name.slice(0, 55) + labelText(' 副本');
    else {
        s.ratio = current().ratio || '16:9';
        s.layers.splice(1, 1);
        s.layers[1].speaker = labelText('旁白');
    }
    edits.before();
    project.scenes.splice(idx + 1, 0, s);
    goto(idx + 1);
    changed();
}
function prune() {
    const keep = new Set(project.scenes.flatMap((s) => s.layers.map((l) => l.asset)));
    for (const id of Object.keys(project.assets))
        if (!keep.has(id)) {
            delete project.assets[id];
            images.get(id)?.dispose?.();
            images.delete(id);
        }
}
function manage() {
    stop();
    const reorder = (delta) => {
        if (idx === bound(idx + delta, project.scenes.length - 1)) return;
        edits.before();
        idx = move(project.scenes, idx, idx + delta);
        update();
        changed();
    };
    menu(labelText('管理場景'), [
        [labelText('重新命名'), () => rename(current())],
        [labelText('複製此幕'), () => newScene(true)],
        [labelText('向前移'), () => reorder(-1)],
        [labelText('向後移'), () => reorder(1)],
        [
            labelText('刪除此幕'),
            () => {
                if (project.scenes.length < 2) return toast(labelText('至少保留一幕。'));
                if (confirm(labelText('刪除「') + current().name + '」？')) {
                    edits.before();
                    project.scenes.splice(idx, 1);
                    prune();
                    goto(Math.min(idx, project.scenes.length - 1));
                    changed();
                }
            },
        ],
    ]);
}
function timeline() {
    const strip = $('timeline');
    strip.replaceChildren(
        ...project.scenes.map((s, i) => {
            const b = button('', () => goto(i), 'scene');
            b.setAttribute('aria-current', idx === i);
            const thumb = node('canvas');
            thumb.width = 288;
            thumb.height = 162;
            render(thumb, s, images, { mini: true });
            b.append(thumb, node('em', padded(i + 1)), node('b', s.name));
            return b;
        }),
        button(labelText('新增場景'), () => newScene(), 'addscene', 'plus'),
    );
    const card = strip.children[idx];
    if (
        card.offsetLeft - strip.offsetLeft < strip.scrollLeft ||
        card.offsetLeft - strip.offsetLeft + card.offsetWidth > strip.scrollLeft + strip.clientWidth
    )
        strip.scrollLeft = card.offsetLeft - strip.offsetLeft - 16;
}
function update() {
    const s = current();
    pauseMedia(images, s.layers);
    $('ratio').value = s.ratio || '16:9';
    refreshTitles?.();
    $('title').textContent = project.name;
    $('previewTitle').textContent = s.name;
    $('count').textContent = project.scenes.length + labelText(' 幕');
    $('counter').textContent = padded(idx + 1) + ' / ' + padded(project.scenes.length);
    for (const key of ['particle', 'tone', 'shade', 'seconds', 'transition']) $(key).value = s[key];
    stage.setAttribute(
        'aria-label',
        s.name +
            ' ' +
            s.layers
                .filter((l) => l.visible && l.text)
                .map((l) => l.text)
                .join(' '),
    );
    $('prev').disabled = idx === 0;
    $('next').disabled = idx === project.scenes.length - 1;
    paint();
    timeline();
    panel.render();
    props();
    rollUI?.syncLayer();
    refreshScript?.();
}
function goto(i, auto = false) {
    tools?.done();
    pickedLayer = null;
    panel?.endMultiple();
    if (!auto) stop();
    idx = bound(i, project.scenes.length - 1);
    selected = layerSelection(layers().length - 1);
    drag = null;
    spinUntil = 0;
    rollUI?.reset();
    update();
    const transition = current().transition;
    if (!reduced.matches && transition !== 'cut')
        stage.animate(
            [
                transition === 'slide' ? { transform: 'translateX(6%)', opacity: 0.4 } : { opacity: 0.3 },
                { transform: 'none', opacity: 1 },
            ],
            { duration: 340 },
        );
    if (auto) schedule();
}
function controls() {
    $('play').replaceChildren(icon(playing ? 'pause' : 'play'));
    $('play').setAttribute('aria-label', playing ? labelText('暫停') : labelText('播放'));
    $('playState').textContent = playing ? labelText('演出中') : labelText('編輯模式');
}
function stop() {
    clearTimeout(timer);
    playing = false;
    controls();
}
function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
        if (idx + 1 === project.scenes.length) stop();
        else goto(idx + 1, true);
    }, current().seconds * 1000);
}
function play() {
    if (playing) {
        stop();
        return;
    }
    tools.done();
    playing = true;
    controls();
    if (idx === project.scenes.length - 1 && idx > 0) goto(0, true);
    else schedule();
    startAnim();
}
function show(auto) {
    tools.done();
    $('showDesk').append($('surface'), $('toolStrip'), document.querySelector('.transport'));
    $('show').showModal();
    if (!auto) paint();
    if (auto && !playing) play();
}
function select(i, options) {
    pickedLayer = null;
    const next = pickLayer(selected, i, options);
    if (selected.indices.length > 1 || next.indices.length > 1) tools.done();
    else if (selected.active !== i) tools.changeLayer();
    selected = next;
    panel.render();
    props();
    rollUI.syncLayer(true);
    if (selected.indices.length > 1 && !playing) drawGroup(stage, selected, boxes);
}
function reorder(target) {
    const next = reorderStack(layers(), selected, target);
    if (!next) return;
    tools.done();
    stop();
    edits.before();
    current().layers = next.layers;
    selected = next.selection;
    update();
    changed();
}
function editGroup(values) {
    const group = selectedLayers();
    if (!group.some((l) => Object.entries(values).some(([k, v]) => l[k] !== v))) return;
    stop();
    edits.before();
    for (const l of group) Object.assign(l, values);
    update();
    changed();
}
function positionLayers(points, gesture) {
    if (!points.some(({ layer, x, y }) => layer.x !== x || layer.y !== y)) return;
    if (gesture)
        edits.before(gesture, () =>
            gesture.points.every(({ layer, x, y }) => layer.x === x && layer.y === y),
        );
    else edits.before();
    for (const { layer, x, y } of points) Object.assign(layer, { x, y });
    changed();
    if (!gesture) props();
}
function align(action) {
    stop();
    const items = selected.indices.map((i) => ({ layer: layers()[i], frame: boxes[i] }));
    positionLayers(aligned(items, action, stage.width, stage.height));
}
function edit(target, values) {
    if (Object.entries(values).every(([key, value]) => target[key] === value)) return;
    stop();
    edits.before();
    Object.assign(target, values);
    update();
    changed();
}
function removeLayer() {
    if (!chosen() || selectedLayers().some((l) => l.locked)) return;
    tools.done();
    stop();
    edits.before();
    const first = selected.indices[0];
    current().layers = layers().filter((_, i) => !selected.indices.includes(i));
    selected = layerSelection(Math.min(first, layers().length - 1));
    panel.endMultiple();
    prune();
    update();
    changed();
}
function props() {
    propEvents?.abort();
    propEvents = new AbortController();
    const l = chosen(),
        dest = $('properties');
    dest.replaceChildren();
    if (selected.indices.length > 1) return panel.groupProps(dest);
    if (!l) {
        dest.append(node('p', labelText('新增圖層開始編輯。')));
        return;
    }
    if (isMedia(l) && l.visible) mediaControls(dest, images.get(l.asset), propEvents.signal);
    if (l.locked) {
        dest.append(button(labelText('解除鎖定'), () => edit(l, { locked: false })));
        return;
    }
    const text = l.kind === 'dialogue' || l.kind === 'note';
    const title = node(
        'h3',
        text
            ? l.kind === 'dialogue'
                ? labelText('對話編輯')
                : labelText('情報編輯')
            : labelText('圖層設定'),
        'propsTitle',
    );
    title.prepend(icon(text ? l.kind : 'settings'));
    dest.append(title);
    function field(parent, name, key, config) {
        const label = node('label', name),
            el = node(config.options ? 'select' : config.lines ? 'textarea' : 'input');
        let value;
        if (config.options) for (const [v, t] of Object.entries(config.options)) el.add(new Option(t, v));
        else if (config.max) {
            value = node(
                'span',
                Math.round(l[key] ?? config.defaultValue) + (config.unit || ''),
                'rangeValue',
            );
            label.append(value);
            el.type = 'range';
            el.min = config.min || 0;
            el.max = config.max;
        } else if (config.color) el.type = 'color';
        else el.maxLength = config.length;
        el.value = l[key] ?? config.defaultValue;
        el.addEventListener('input', () => {
            const previous = l[key],
                next = config.max ? Number(el.value) : el.value;
            if (previous === next) return;
            if (config.options) edits.before();
            else edits.before(el, () => l[key] === previous);
            l[key] = next;
            if (value) value.textContent = el.value + (config.unit || '');
            changed();
        });
        el.addEventListener('blur', () => finishEdit(el));
        if (config.max) el.addEventListener('change', () => finishEdit(el));
        label.append(el);
        parent.append(label);
    }
    function checkField(key, text, initial = false) {
        const el = node('input'),
            label = node('label', labelText(text), 'tick');
        el.type = 'checkbox';
        el.checked = l[key] ?? initial;
        el.addEventListener('change', () => edit(l, { [key]: el.checked }));
        label.prepend(el);
        dest.append(label);
    }
    if (l.kind === 'audio') return;
    if (l.kind === 'caption') {
        field(dest, labelText('字幕'), 'text', { lines: true, length: 2000 });
        field(dest, labelText('文字顏色'), 'color', { color: true });
        field(dest, labelText('字體大小'), 'size', { min: 18, max: 88, unit: 'px' });
        field(dest, labelText('跑馬燈速度'), 'speed', { max: 240, unit: ' px/s' });
        checkField('showBackground', '顯示背景', true);
    }
    if (l.kind === 'portrait' || l.kind === 'model') checkField('avatar', '說話反應');
    if (l.kind === 'video') checkField('fill', '填滿畫布');
    if (text) {
        const options = node('div', undefined, 'checks');
        for (const [key, name] of [
            ['showBackground', '顯示背景'],
            ['showTitle', '顯示標題'],
        ]) {
            const check = node('input');
            check.type = 'checkbox';
            check.checked = l[key] !== false;
            check.addEventListener('change', () => edit(l, { [key]: check.checked }));
            const label = node('label', labelText(name), 'tick');
            label.prepend(check);
            options.append(label);
        }
        dest.append(options);
        field(dest, l.kind === 'dialogue' ? labelText('說話角色') : labelText('標題'), 'speaker', {
            length: 40,
        });
        field(dest, l.kind === 'dialogue' ? labelText('台詞內容') : labelText('情報內容'), 'text', {
            lines: true,
            length: 180,
        });
        field(dest, labelText('框體樣式'), 'box', {
            options: {
                glass: labelText('夜幕玻璃'),
                paper: labelText('羊皮紙'),
                retro: labelText('復古黑框'),
            },
        });
    }
    if (l.kind === 'model') {
        if (images.get(l.asset).animated) checkField('motion', '播放模型動畫');
        field(dest, labelText('水平旋轉'), 'yaw', { min: -180, max: 180, unit: '°' });
        field(dest, labelText('俯仰角度'), 'pitch', { min: -90, max: 90, unit: '°' });
    } else if (l.asset) {
        if (['background', 'portrait'].includes(l.kind))
            dest.append(button(labelText('更換圖片'), () => artMenu(l.kind, l)));
        field(dest, labelText('濾鏡'), 'filter', {
            options: {
                none: labelText('原色'),
                mono: labelText('黑白'),
                sepia: labelText('懷舊'),
                blur: labelText('柔焦'),
                contrast: labelText('高對比'),
                pixel: labelText('像素'),
            },
        });
        dest.append(
            button(labelText('水平翻轉'), () => {
                edits.before();
                l.flip = !l.flip;
                changed();
            }),
        );
    }
    if (l.kind === 'dice') {
        dest.append(
            node('p', l.text),
            button(labelText('調整骰子材質'), () => {
                rollUI.syncLayer(true);
                tab('dice');
            }),
        );
    }
    field(dest, labelText('混合模式'), 'blend', {
        options: Object.fromEntries(blends.map((key, i) => [key, labelText(blendNames[i])])),
        defaultValue: 'source-over',
    });
    field(dest, labelText('不透明度'), 'opacity', { max: 100, unit: '%' });
    const position = node('details');
    position.append(node('summary', labelText('位置與縮放')));
    dest.append(position);
    field(position, labelText('水平位置'), 'x', { max: W });
    field(position, labelText('垂直位置'), 'y', { max: H });
    field(position, labelText('縮放'), 'scale', { min: 20, max: 200, unit: '%' });
    field(position, labelText('旋轉'), 'rotation', { min: -180, max: 180, unit: '°', defaultValue: 0 });
}
function add(l, asset) {
    tools.done();
    stop();
    if (layers().length >= 16) throw new Error(labelText('每幕最多 16 個圖層。'));
    const i = l.kind === 'background' ? 0 : layers().length;
    edits.before();
    if (asset) {
        project.assets[l.asset] = asset.data;
        images.set(l.asset, asset.image);
    }
    layers().splice(i, 0, l);
    selected = layerSelection(i);
    panel.endMultiple();
    if (l.kind === 'dice') {
        spinUntil = performance.now() + 650;
        startAnim();
    }
    update();
    changed();
}
function addMenu() {
    stop();
    menu(labelText('新增圖層'), [
        [labelText('背景'), () => artMenu('background')],
        [labelText('3D 模型'), modelMenu],
        [labelText('角色立繪'), () => artMenu('portrait')],
        [
            labelText('對話框'),
            () => add(layer('dialogue', { speaker: labelText('旁白'), text: '', box: 'glass' })),
        ],
        [
            labelText('情報卡'),
            () => add(layer('note', { speaker: labelText('線索'), text: '', box: 'paper' })),
        ],
        [labelText('擲骰結果'), () => tab('dice')],
        [labelText('字幕'), () => add(captionLayer(labelText('字幕')))],
        [labelText('匯入素材'), imports.browse],
    ]);
}
let modelPicker;
function modelMenu() {
    const insert = (file) => imports.insert({ files: [file] });
    menu(labelText('3D 模型'), [
        [
            labelText('匯入 GLB、glTF 或 OBJ'),
            () => {
                const input = $('modelFile');
                input.value = '';
                modelPicker?.abort();
                modelPicker = new AbortController();
                input.addEventListener(
                    'change',
                    run(async () => {
                        const file = input.files[0];
                        if (file) await insert(file);
                    }),
                    { once: true, signal: modelPicker.signal },
                );
                input.click();
            },
        ],
        [
            labelText('示範八面體'),
            () =>
                insert(
                    new File(
                        [
                            `v 0 1 0
v 1 0 0
v 0 0 1
v -1 0 0
v 0 0 -1
v 0 -1 0
f 1 3 2
f 1 4 3
f 1 5 4
f 1 2 5
f 6 2 3
f 6 3 4
f 6 4 5
f 6 5 2`,
                        ],
                        labelText('示範八面體') + '.obj',
                    ),
                ),
        ],
    ]);
}
let uploadController;
function artMenu(kind, replace) {
    uploadController?.abort();
    uploadController = new AbortController();
    stop();
    const origin = current();
    function use(id, name, asset) {
        if (origin !== current() || (replace && !layers().includes(replace)))
            throw new Error(labelText('場景已變更，請重新選圖。'));
        if (replace) {
            if (replace.asset === id && replace.name === name.slice(0, 60)) return;
            edits.before();
            if (asset) {
                project.assets[id] = asset.data;
                images.set(id, asset.image);
            }
            replace.asset = id;
            replace.name = name.slice(0, 60);
            prune();
            update();
            changed();
        } else add(layer(kind, { asset: id, name: name.slice(0, 60) }), asset);
    }
    const presets =
        kind === 'background'
            ? {
                  observatory: labelText('午夜觀測室'),
                  library: labelText('禁書之館'),
                  harbor: labelText('霧港碼頭'),
              }
            : { astronomer: labelText('莉賽雅') };
    menu(labelText('選擇圖片'), [
        ...Object.entries(presets).map(([id, name]) => [name, () => use(id, name)]),
        [
            labelText('上傳圖片'),
            () => {
                $('upload').value = '';
                $('upload').addEventListener(
                    'change',
                    run(async () => {
                        const file = $('upload').files[0];
                        if (!file) return;
                        const { id, data, image } = await readImage(file);
                        if (!loading) use(id, file.name, { data, image });
                    }),
                    { once: true, signal: uploadController.signal },
                );
                $('upload').click();
            },
        ],
    ]);
}
async function readImage(file) {
    const data = await imageData(file);
    const image = new Image();
    image.src = data;
    await image.decode();
    const id = 'img-' + crypto.randomUUID();
    if (!valid({ ...project, assets: { ...project.assets, [id]: data } }))
        throw new Error(labelText('圖片格式不支援或超過專案容量。'));
    return { id, data, image };
}
async function insertLayers(items, assets, { replace = 0, selectAll = false, onTop = false } = {}) {
    stop();
    const origin = current(),
        revision = authorVersion,
        original = selected;
    if (layers().length + items.length - replace > 16) throw new Error(labelText('每幕最多 16 個圖層。'));
    const list = [...layers()];
    const position = onTop ? list.length : (selected.indices.at(-1) ?? -1) + 1 - replace;
    list.splice(position, replace, ...items);
    const scenes = [...project.scenes];
    scenes[idx] = { ...origin, layers: list };
    const used = new Set(scenes.flatMap((s) => s.layers.map((l) => l.asset)));
    const retained = Object.entries(project.assets).filter(([id]) => used.has(id));
    const draft = { ...project, scenes, assets: { ...Object.fromEntries(retained), ...assets } };
    const cache = await loadImages(draft, images, startAnim);
    if (revision !== authorVersion || current() !== origin || selected !== original || loading) {
        releaseModels(cache, images);
        throw new Error(labelText('場景已變更，請重試。'));
    }
    tools.done();
    edits.before();
    releaseModels(images, cache);
    images = cache;
    project.assets = draft.assets;
    origin.layers = list;
    const active = items.length > 0 ? position + items.length - 1 : Math.min(position, list.length - 1);
    selected = selectAll
        ? layerSelection(
              active,
              items.map((_, i) => position + i),
          )
        : layerSelection(active);
    panel.endMultiple();
    update();
    changed();
}
function paste(parts, { onTop = false } = {}) {
    const { items, assets } = clipboardLayers(parts, project.assets);
    return insertLayers(items, assets, { selectAll: true, onTop });
}
function insertParts(parts, replace = 0) {
    const assets = Object.fromEntries(parts.map(({ layer, data }) => [layer.asset, data]));
    return insertLayers(
        parts.map((part) => part.layer),
        assets,
        { replace },
    );
}
function flatten(count) {
    const cv = node('canvas');
    cv.width = stage.width;
    cv.height = stage.height;
    const ctx = cv.getContext('2d');
    const end = selected.indices.at(-1) + 1;
    const list = layers().slice(end - count, end);
    if (list.length !== count || list.some((l) => l.locked || !l.visible || l.kind === 'audio')) return;
    for (const l of list)
        paintLayer(
            ctx,
            l,
            images,
            0,
            cv.width,
            cv.height,
            frameOptions.time,
            l.avatar ? frameOptions.voice : 0,
        );
    const part = rasterPart(cv, chosen().name, list);
    if (!part) throw new Error(labelText('選區沒有可用像素。'));
    return insertParts([part], count);
}
function point(e) {
    const r = stage.getBoundingClientRect();
    return [((e.clientX - r.left) * stage.width) / r.width, ((e.clientY - r.top) * stage.height) / r.height];
}
function overTitle(x, y) {
    const rect = titleRect;
    return rect && x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}
function layersAt(event) {
    const [x, y] = point(event);
    const indices = [];
    for (let i = boxes.length - 1; i >= 0; i--) {
        if (boxes[i]?.contains(x, y) && layers()[i].opacity > 0) indices.push(i);
    }
    return { title: overTitle(x, y), indices };
}
function canvasControls(shareRoll) {
    const editor = {
        project: () => project,
        selection: () => selected,
        selectedLayers,
        editGroup,
        align,
        positionLayers,
        endMultiple: () => panel.endMultiple(),
        picking: () => panel.picking(),
        chosen,
        current,
        layers,
        select,
        edit,
        edits,
        changed,
        finishEdit,
        stop,
        props,
        addMenu,
        rename,
        reorder,
        point,
        layersAt,
        shareRoll,
        chooseLayer(index) {
            if (!$('show').open) tab('layers');
            select(index);
            pickedLayer = chosen();
        },
        paste,
        insertParts,
        flatten,
        go: goto,
        remove: removeLayer,
        box: () => boxes[selected.active],
        images: () => images,
        asset: (id) => project.assets[id],
        busy: () => loading || drag || playing,
        titles: () => {
            if ($('show').open) $('show').close();
            tab('effects');
            $('titleColor').focus();
        },
        live,
        play,
        blocked: () => loading || !!drag,
        version: () => authorVersion,
        addCaption: () => add(captionLayer(labelText('字幕'))),
    };
    imports = initImports(editor);
    editor.imports = imports;
    tools = initLayerTools(editor);
    panel = initLayerPanel({ ...editor, open: tools.open });
    stage.addEventListener('pointerdown', (e) => {
        if (playing || !e.isPrimary || e.button !== 0 || tools.down(e)) return;
        const { title, indices } = layersAt(e);
        // A deliberate stack pick gets the next drag, even under another layer.
        const picked = pickedLayer === chosen() && indices.includes(selected.active);
        pickedLayer = null;
        if (title && !picked) {
            if (!$('show').open) tab('effects');
            return;
        }
        const i = picked ? selected.active : indices[0];
        if (i === undefined) return;
        if (!$('show').open) tab('layers');
        if (e.shiftKey || e.ctrlKey || e.metaKey) return select(i, { toggle: true });
        if (!selected.indices.includes(i) || selected.indices.length === 1) select(i);
        const group = selectedLayers();
        if (group.some((l) => l.locked)) return;
        const [x, y] = point(e);
        drag = { points: positions(group), x, y, id: e.pointerId };
        stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', (e) => {
        if (!drag) return tools.move(e);
        if (drag.id !== e.pointerId) return;
        const [x, y] = point(e);
        const dx = Math.round(((x - drag.x) * W) / stage.width);
        const dy = Math.round(((y - drag.y) * H) / stage.height);
        positionLayers(translated(drag.points, dx, dy), drag);
    });
    stage.addEventListener('lostpointercapture', () => {
        tools.end();
        if (drag) finishEdit(drag);
        drag = null;
        props();
    });
}
function showCue(cue, index) {
    stop();
    const s = current(),
        list = layers();
    let target = chosen()?.kind === 'dialogue' ? chosen() : list.findLast((l) => l.kind === 'dialogue');
    if (target?.locked) target = list.findLast((l) => l.kind === 'dialogue' && !l.locked);
    if (!target && list.length >= 16) throw new Error(labelText('每幕最多 16 個圖層。'));
    if (
        s.cueIndex === index &&
        target?.speaker === cue.speaker &&
        target.text === cue.text &&
        target.visible &&
        target.opacity
    )
        return;
    edits.before();
    if (!target) {
        target = layer('dialogue', { box: 'glass' });
        list.push(target);
    }
    Object.assign(target, cue, { visible: true, opacity: target.opacity || 100 });
    if (chosen() !== target || selected.indices.length > 1) tools.done();
    selected = layerSelection(list.indexOf(target));
    panel.endMultiple();
    s.cueIndex = index;
    update();
    changed();
}

async function insertSavedScene(file) {
    if (!valid(file) || file.scenes.length !== 1) throw new Error(labelText('請選有效的單幕場景檔。'));
    if (project.scenes.length >= 32) throw new Error(labelText('最多 32 幕。'));
    const version = authorVersion,
        origin = current();
    const s = structuredClone(file.scenes[0]),
        assets = { ...project.assets };
    for (const old of new Set(s.layers.map((l) => l.asset).filter((id) => Object.hasOwn(file.assets, id)))) {
        const id =
            Object.hasOwn(assets, old) && assets[old] !== file.assets[old]
                ? old.split('-')[0] + '-' + crypto.randomUUID()
                : old;
        assets[id] = file.assets[old];
        if (id !== old) for (const l of s.layers) if (l.asset === old) l.asset = id;
    }
    const scenes = [...project.scenes];
    scenes.splice(idx + 1, 0, s);
    const next = { ...project, assets, scenes };
    const cache = await loadImages(next, images, startAnim);
    if (version !== authorVersion || current() !== origin || loading) {
        releaseModels(cache, images);
        throw new Error(labelText('場景已變更，請重試。'));
    }
    edits.before();
    project = next;
    releaseModels(images, cache);
    images = cache;
    goto(idx + 1);
    changed();
}

async function replaceProject(draft) {
    if (loading) return;
    loading = true;
    try {
        const cache = await loadImages(draft, undefined, startAnim);
        if (!confirm(labelText('將取代目前草稿。已匯出需要保留的專案嗎？'))) {
            releaseModels(cache, images);
            return;
        }
        live.blackout();
        edits.clear();
        project = draft;
        releaseModels(images, cache);
        images = cache;
        goto(0);
        changed();
        return true;
    } finally {
        loading = false;
        historyButtons();
    }
}
function projects() {
    stop();
    menu(labelText('專案'), [
        [
            labelText('匯出專案'),
            () =>
                download(
                    new Blob([JSON.stringify(project)], { type: 'application/json' }),
                    project.name + '.json',
                ),
        ],
        [
            labelText('匯入專案'),
            () => {
                $('importFile').value = '';
                $('importFile').click();
            },
        ],
        [
            labelText('新建空白專案'),
            () =>
                replaceProject({
                    version: 1,
                    name: labelText('未命名劇團'),
                    assets: {},
                    scenes: [{ ...scene(labelText('第一幕')), layers: [] }],
                }),
        ],
        [labelText('載入示範'), () => replaceProject(example())],
    ]);
}
async function studio() {
    let stored;
    try {
        store = await openStore();
        stored = await store.load();
    } catch {
        store = null;
    }
    project = stored || example();
    try {
        images = await loadImages(project, undefined, startAnim);
    } catch (error) {
        if (stored)
            $('studio').before(
                button(labelText('匯出專案'), () =>
                    download(
                        new Blob([JSON.stringify(stored)], { type: 'application/json' }),
                        stored.name + '.json',
                    ),
                ),
            );
        throw error;
    }
    $('studio').hidden = false;
    selected = layerSelection(layers().length - 1);
    for (const b of document.querySelectorAll('[data-tab]'))
        b.addEventListener('click', () => tab(b.dataset.tab));
    for (const id of ['tone', 'particle', 'shade', 'seconds', 'transition']) {
        const el = $(id);
        el.addEventListener('change', () => {
            if (id === 'seconds') el.value = Math.max(2, Math.min(90, Number(el.value) || 6));
            const value = ['seconds', 'shade'].includes(id) ? Number(el.value) : el.value;
            if (current()[id] === value) return;
            edits.before();
            current()[id] = value;
            changed();
        });
    }
    for (const key of Object.keys(formats)) $('ratio').add(new Option(key, key));
    $('ratio').addEventListener('change', () => edit(current(), { ratio: $('ratio').value }));
    refreshTitles = initTitles({ current, edit, rename });
    $('projects').addEventListener('click', projects);
    $('rename').addEventListener('click', () => rename(project));
    $('importFile').addEventListener(
        'change',
        run(async () => {
            const file = $('importFile').files[0];
            if (!file) return;
            if (file.size > 24 * 1024 ** 2) throw new Error(labelText('專案超過 24 MiB。'));
            await replaceProject(JSON.parse(await file.text()));
        }),
    );
    $('addLayer').addEventListener('click', addMenu);
    $('manage').addEventListener('click', manage);
    $('expand').addEventListener('click', () => show(false));
    $('preview').addEventListener('click', () => show(true));
    $('show').addEventListener('close', () => {
        stop();
        tools.done();
        document
            .querySelector('.stagepanel')
            .append($('surface'), $('toolStrip'), document.querySelector('.transport'));
        paint();
    });
    $('prev').addEventListener('click', () => goto(idx - 1));
    $('next').addEventListener('click', () => goto(idx + 1));
    $('play').addEventListener('click', play);
    historyControls();
    const account = initAccount({
        getProject: () => project,
        replaceProject,
        resetRoll: () => rollUI?.clearSession(),
        recallRoll(entry) {
            stop();
            tab('dice');
            rollUI.recall(entry);
            $('result').scrollIntoView({ block: 'nearest' });
        },
    });
    const { publishCue, shareRoll } = initShare(
        () => {
            stop();
            spinUntil = 0;
            paint();
            return structuredClone(current());
        },
        (canvas, s) => render(canvas, s, images, frameOptions),
        account,
    );
    live = initLive({ wake: startAnim, images: () => images, stop });
    canvasControls(shareRoll);
    refreshScript = initScript({ current, edits, changed, finishEdit, apply: showCue, publish: publishCue });
    initSceneLibrary(() => sceneFile(project, current()), insertSavedScene);
    rollUI = initRoll({
        account,
        shareRoll,
        add,
        scene: current,
        selected: rollLayer,
        beforeChange: () => edits.before(),
        change: changed,
    });
    update();
    if (!store) status(labelText('僅此分頁'));
    else if (stored) status(labelText('已自動儲存'));
    else changed();
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stop();
            pauseMedia(images);
            live.voice.stop();
            if (dirty) save();
        }
    });
    window.addEventListener('beforeunload', (e) => {
        if (dirty) e.preventDefault();
    });
}
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.has('watch')) audience(hash.get('watch'));
else
    studio().catch((error) => {
        status(labelText('載入失敗'));
        $('studio').before(node('p', labelText('無法讀取劇場。') + error.message));
    });
globalThis.addEventListener('hashchange', () => location.reload());
