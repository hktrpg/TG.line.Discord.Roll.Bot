import { labelText, localizePage } from './locale.mjs';
import { $, icon, button, node, run, toast, reduced, download } from './ui.mjs';
import {
    W,
    H,
    layer,
    scene,
    example,
    names,
    render,
    src,
    valid,
    loadImages,
    releaseModels,
} from './scene.mjs';
import { initScript } from './script.mjs';
import { initSceneLibrary, sceneFile } from './scene-library.mjs';
import { createHistory } from './history.mjs';
import { openStore } from './storage.mjs';
import { initRoll } from './roll.mjs';
import { initShare } from './share.mjs';
import { audience } from './player.mjs';

localizePage(document.documentElement);
for (const el of document.querySelectorAll('[data-i]')) el.replaceWith(icon(el.dataset.i));
for (const b of document.querySelectorAll('[data-close]'))
    b.addEventListener('click', () => b.closest('dialog').close());
let project,
    images,
    store,
    idx = 0,
    selected = 0,
    drag,
    boxes = [],
    timer,
    playing = false,
    raf,
    lastPaint,
    spinUntil = 0;
let refreshScript,
    rollUI,
    authorVersion = 0,
    saveTimer,
    chain = Promise.resolve(),
    dirty = false,
    loading = false;
const stage = $('stage'),
    current = () => project.scenes[idx],
    layers = () => current().layers,
    chosen = () => layers()[selected];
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
    if (loading || drag || document.querySelector('dialog[open]')) return;
    loading = true;
    $('studio').inert = true;
    stop();
    try {
        await edits.restore(
            redo,
            (state) => loadImages(state.draft, images),
            (state, cache) => {
                project = state.draft;
                releaseModels(images, cache);
                images = cache;
                idx = state.idx;
                selected = state.selected;
                spinUntil = 0;
                rollUI?.(true);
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
                document.querySelector('dialog[open]')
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
function paint(time = 0) {
    const t = reduced.matches ? 0 : Math.max(0, (spinUntil - performance.now()) / 650);
    boxes = render(stage, current(), images, { time, spin: t * t * 6.28 });
}
function animate(now) {
    if (!playing && now >= spinUntil) {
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
    $('title').textContent = project.name;
    $('showTitle').textContent = s.name;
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
    stack();
    props();
    rollUI?.();
    refreshScript?.();
}
function goto(i, auto = false) {
    if (!auto) stop();
    idx = bound(i, project.scenes.length - 1);
    selected = layers().length - 1;
    drag = null;
    spinUntil = 0;
    rollUI?.(true);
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
    playing = true;
    controls();
    if (idx === project.scenes.length - 1 && idx > 0) goto(0, true);
    else schedule();
    startAnim();
}
function show(auto) {
    $('showDesk').append($('surface'), document.querySelector('.transport'));
    $('show').showModal();
    if (auto && !playing) play();
}
function select(i) {
    selected = i;
    stack();
    props();
    rollUI();
}
function reorder(from, to) {
    if (from === bound(to, layers().length - 1)) return;
    edits.before();
    selected = move(layers(), from, to);
    changed();
    select(selected);
}
function layerMenu(i) {
    stop();
    select(i);
    menu(layers()[i].name, [
        [labelText('重新命名'), () => rename(chosen())],
        [labelText('向上移'), () => reorder(i, i + 1)],
        [labelText('向下移'), () => reorder(i, i - 1)],
        [labelText('複製圖層'), () => add(structuredClone(chosen()))],
        [
            labelText('刪除圖層'),
            () => {
                if (!confirm(labelText('刪除「') + chosen().name + '」？')) return;
                edits.before();
                layers().splice(i, 1);
                prune();
                changed();
                select(Math.min(i, layers().length - 1));
            },
        ],
    ]);
}
let dragging;
function stack() {
    const rows = layers().map((l, i) => {
        const row = node('div', undefined, 'layer' + (i === selected ? ' selected' : ''));
        row.draggable = true;
        row.addEventListener('dragstart', (e) => {
            dragging = l;
            e.dataTransfer.setData('text/plain', 'layer');
        });
        row.addEventListener('dragover', (e) => {
            if (dragging) e.preventDefault();
        });
        row.addEventListener('dragend', () => (dragging = null));
        row.addEventListener('drop', (e) => {
            e.preventDefault();
            const j = layers().indexOf(dragging);
            if (j !== -1) reorder(j, i);
            dragging = null;
        });
        const pick = button('', () => select(i), 'pick');
        const grip = node('span', undefined, 'grip');
        grip.append(icon('grip'));
        if (l.kind === 'model') {
            const badge = node('span', undefined, 'swatch');
            badge.append(icon('model'));
            pick.append(badge);
        } else if (l.asset) {
            const img = node('img');
            img.src = src(project, l.asset);
            img.alt = '';
            pick.append(img);
        } else {
            const swatch = node('span', undefined, 'swatch');
            swatch.append(icon(l.kind));
            pick.append(swatch);
        }
        const title = node('span');
        title.append(node('strong', l.name), node('small', names[l.kind]));
        pick.append(title);
        const eye = button(
            '',
            () => {
                edits.before();
                l.visible = !l.visible;
                stack();
                changed();
            },
            'icon bare',
            l.visible ? 'eye' : 'hidden',
        );
        eye.setAttribute('aria-label', (l.visible ? labelText('隱藏') : labelText('顯示')) + l.name);
        const more = button('', () => layerMenu(i), 'icon bare', 'more');
        more.setAttribute('aria-label', labelText('管理') + l.name);
        row.append(grip, pick, eye, more);
        return row;
    });
    $('layerList').replaceChildren(...rows.reverse());
}
function props() {
    const l = chosen(),
        dest = $('properties');
    dest.replaceChildren();
    if (!l) {
        dest.append(node('p', labelText('新增圖層開始編輯。')));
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
            value = node('span', l[key] + (config.unit || ''), 'rangeValue');
            label.append(value);
            el.type = 'range';
            el.min = config.min || 0;
            el.max = config.max;
        } else el.maxLength = config.length;
        el.value = l[key];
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
    if (text) {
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
        field(dest, labelText('水平旋轉'), 'yaw', { min: -180, max: 180, unit: '°' });
        field(dest, labelText('俯仰角度'), 'pitch', { min: -90, max: 90, unit: '°' });
    } else if (l.asset) {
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
            button(labelText('調整骰子材質'), () => tab('dice')),
        );
    }
    field(dest, labelText('不透明度'), 'opacity', { max: 100, unit: '%' });
    const position = node('details');
    position.append(node('summary', labelText('位置與縮放')));
    dest.append(position);
    field(position, labelText('水平位置'), 'x', { max: W });
    field(position, labelText('垂直位置'), 'y', { max: H });
    field(position, labelText('縮放'), 'scale', { min: 20, max: 200, unit: '%' });
}
function add(l, asset) {
    stop();
    if (layers().length >= 16) throw new Error(labelText('每幕最多 16 個圖層。'));
    const i = l.kind === 'background' ? 0 : layers().length;
    edits.before();
    if (asset) {
        project.assets[l.asset] = asset.data;
        images.set(l.asset, asset.image);
    }
    layers().splice(i, 0, l);
    selected = i;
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
    ]);
}
let modelPicker;
function modelMenu() {
    const origin = current();
    async function insert(file) {
        const { readModelFile, loadModel } = await import('./model.mjs');
        const data = await readModelFile(file),
            id = 'model-' + crypto.randomUUID();
        const model = layer('model', {
            asset: id,
            name: file.name.replace(/\.[^.]+$/, '').slice(0, 60),
            yaw: 0,
            pitch: 0,
        });
        if (!valid({ ...project, assets: { ...project.assets, [id]: data } }))
            throw new Error(labelText('專案素材容量不足。'));
        if (origin.layers.length >= 16) throw new Error(labelText('每幕最多 16 個圖層。'));
        const image = await loadModel(data);
        if (
            loading ||
            origin !== current() ||
            origin.layers.length >= 16 ||
            !valid({ ...project, assets: { ...project.assets, [id]: data } })
        ) {
            image.dispose();
            throw new Error(labelText('場景已變更，請重試。'));
        }
        add(model, { data, image });
    }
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
                        if (
                            !['image/webp', 'image/jpeg', 'image/png'].includes(file.type) ||
                            file.size > 8 * 1024 ** 2
                        )
                            throw new Error(labelText('請選 8 MiB 內的 PNG、JPEG 或 WebP。'));
                        const bitmap = await createImageBitmap(file),
                            cv = node('canvas');
                        const ratio = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
                        cv.width = Math.max(1, Math.round(bitmap.width * ratio));
                        cv.height = Math.max(1, Math.round(bitmap.height * ratio));
                        cv.getContext('2d').drawImage(bitmap, 0, 0, cv.width, cv.height);
                        bitmap.close();
                        const data = cv.toDataURL('image/webp', 0.85);
                        const im = new Image();
                        im.src = data;
                        await im.decode();
                        const id = 'img-' + crypto.randomUUID();
                        if (!valid({ ...project, assets: { ...project.assets, [id]: data } }))
                            throw new Error(labelText('圖片格式不支援或超過專案容量。'));
                        if (!loading) use(id, file.name, { data, image: im });
                    }),
                    { once: true, signal: uploadController.signal },
                );
                $('upload').click();
            },
        ],
    ]);
}
function point(e) {
    const r = stage.getBoundingClientRect();
    return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height];
}
function canvasControls() {
    stage.addEventListener('pointerdown', (e) => {
        if (playing || $('show').open || !e.isPrimary || e.button !== 0) return;
        const [x, y] = point(e);
        const i = boxes.findLastIndex((b) => b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
        if (i === -1) return;
        tab('layers');
        select(i);
        const l = chosen();
        drag = { l, dx: x - l.x, dy: y - l.y, id: e.pointerId };
        stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', (e) => {
        if (!drag || drag.id !== e.pointerId) return;
        const [x, y] = point(e);
        const nextX = Math.round(bound(x - drag.dx, W)),
            nextY = Math.round(bound(y - drag.dy, H));
        const l = drag.l,
            startX = l.x,
            startY = l.y;
        if (nextX === startX && nextY === startY) return;
        edits.before(drag, () => l.x === startX && l.y === startY);
        l.x = nextX;
        l.y = nextY;
        changed();
    });
    stage.addEventListener('lostpointercapture', () => {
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
    selected = list.indexOf(target);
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
    const cache = await loadImages(next, images);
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
        const cache = await loadImages(draft);
        if (!confirm(labelText('將取代目前草稿。已匯出需要保留的專案嗎？'))) {
            releaseModels(cache, images);
            return;
        }
        edits.clear();
        project = draft;
        releaseModels(images, cache);
        images = cache;
        goto(0);
        changed();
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
        images = await loadImages(project);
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
    selected = layers().length - 1;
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
        document.querySelector('.stagepanel').append($('surface'), document.querySelector('.transport'));
    });
    $('prev').addEventListener('click', () => goto(idx - 1));
    $('next').addEventListener('click', () => goto(idx + 1));
    $('play').addEventListener('click', play);
    historyControls();
    canvasControls();
    const publishCue = initShare(
        () => {
            stop();
            spinUntil = 0;
            paint();
            return structuredClone(current());
        },
        (canvas, s) => render(canvas, s, images),
    );
    refreshScript = initScript({ current, edits, changed, finishEdit, apply: showCue, publish: publishCue });
    initSceneLibrary(() => sceneFile(project, current()), insertSavedScene);
    rollUI = initRoll({
        add,
        scene: current,
        selected: chosen,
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
