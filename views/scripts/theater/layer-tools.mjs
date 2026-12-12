import { labelText as t } from './locale.mjs';
import { $, run, toast } from './ui.mjs';
import { titleMenu } from './title.mjs';
import { popup, closePopup } from './popup.mjs';
import { createSelection } from './selection.mjs';
import { createTransform } from './transform.mjs';
import { blends } from './geometry.mjs';
import { diceFlags, diceOnly } from './roll.mjs';

export const blendNames = ['正常', '色彩增值', '濾色', '覆蓋', '柔光', '差值'];

export function raiseAtPoint(editor, event) {
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || editor.busy()) return;
    const { title, indices } = editor.layersAt(event);
    const index = indices[0];
    const list = editor.layers();
    const layer = list[index];
    // A double click on empty scenery must not cover the actors with the backdrop.
    if (title || !layer || layer.locked || layer.kind === 'background' || index === list.length - 1) return;
    // The multi-select studio moves the selection as a unit. Keep group edits explicit.
    const selected = editor.selection?.();
    if (selected) {
        if (editor.picking() || selected.indices.length !== 1 || selected.active !== index) return;
        editor.reorder('front');
    } else {
        editor.reorder(index, list.length - 1);
    }
}

export function initLayerTools(editor) {
    const { chosen, layers, select, current, point, edit, stop } = editor;
    const stage = $('stage');
    let clipboard,
        scene,
        dimensions,
        preferLayer = false;
    const useSystemClipboard = () => {
        preferLayer = false;
    };
    window.addEventListener('blur', useSystemClipboard);
    document.addEventListener('copy', useSystemClipboard);
    document.addEventListener('cut', useSystemClipboard);
    const transform = createTransform(editor, done);
    const selection = createSelection(stage, point, editor.insertParts, transform.close);
    stage.addEventListener('dblclick', (event) => {
        if (!selection.active && !transform.active) raiseAtPoint(editor, event);
    });
    function done() {
        selection.close();
        transform.close();
    }
    async function copy(cut = false) {
        const layer = chosen();
        if (!layer || (cut && layer.locked)) return;
        if (selection.active) {
            if (!selection.hasArea || !layer.visible) return;
            clipboard = await selection.pixels(cut ? 'cutClipboard' : 'clipboard', layer, editor.images());
            preferLayer = true;
            toast(t(cut ? '已剪下選區' : '已複製選區'));
            return;
        }
        clipboard = { layer: structuredClone(layer), data: editor.asset(layer.asset) };
        preferLayer = true;
        if (cut) editor.remove();
        toast(t(cut ? '已剪下圖層' : '已複製圖層'));
    }
    function duplicate() {
        const layer = chosen();
        if (!layer) return;
        if (!selection.active) return editor.duplicate(layer);
        if (selection.hasArea && layer.visible) return selection.pixels('copy', layer, editor.images());
    }
    function paste() {
        if (clipboard) return editor.paste(structuredClone(clipboard.layer), clipboard.data);
    }
    async function pasteImage() {
        if (!navigator.clipboard?.read) throw new Error(t('請使用 Ctrl+V 貼上圖片。'));
        for (const item of await navigator.clipboard.read()) {
            const type = item.types.find((x) => ['image/png', 'image/jpeg', 'image/webp'].includes(x));
            if (type) return editor.image(await item.getType(type));
        }
        throw new Error(t('剪貼簿沒有圖片。'));
    }
    function styleOptions(l) {
        const dice = l.kind === 'dice';
        const flags = dice ? diceFlags : { showBackground: '顯示背景', showTitle: '顯示標題' };
        const options = Object.entries(flags).map(([key, label]) => {
            const forced = key === 'showText' && !l.dice?.length;
            return [
                label,
                !forced &&
                    (() => {
                        if (key === 'showText' && l.display === 'text')
                            edit(l, { display: 'physical', showText: false });
                        else edit(l, { [key]: l[key] === false });
                    }),
                '',
                () => forced || (key === 'showText' && l.display === 'text') || l[key] !== false,
            ];
        });
        if (dice) {
            const only = () =>
                l.dice.length > 0 && Object.entries(diceOnly).every(([key, value]) => l[key] === value);
            options.unshift([
                '只顯示骰子',
                l.dice.length > 0 &&
                    (() =>
                        edit(
                            l,
                            only() ? { showBackground: true, showTitle: true, showText: true } : diceOnly,
                        )),
                '',
                only,
            ]);
        }
        return options;
    }
    function titleItems() {
        return titleMenu(current(), edit, editor.rename, editor.titles);
    }
    function stageMenu(event) {
        if (event.target !== stage) return open(event);
        const { title, indices } = editor.layersAt(event);
        if (title && !selection.active) {
            stop();
            const stack = layerItems(indices);
            const actions = titleItems();
            if (stack.length > 0) actions.push(null, ['此處圖層', stack]);
            actions.push(['貼上', clipboard ? paste : pasteImage, 'Ctrl+V'], ['新增圖層', editor.addMenu]);
            return popup(event, current().name, actions);
        }
        open(event, selection.active ? null : indices[0], indices);
    }
    function layerItems(indices) {
        return indices.map((i) => {
            const layer = layers()[i];
            return [
                i + 1 + ' · ' + layer.name,
                () => editor.chooseLayer(i),
                layer.locked ? t('已鎖定') : '',
                layer === chosen(),
            ];
        });
    }
    function open(event, index, indices = []) {
        stop();
        if (index != null && index >= 0 && index !== layers().indexOf(chosen())) {
            select(index);
        }
        const l = chosen(),
            i = layers().indexOf(l),
            last = layers().length - 1;
        const canCopy = l && (!selection.active || (l.visible && selection.hasArea));
        const items = [];
        if (indices.length > 1 || (selection.active && indices.length === 1 && indices[0] !== i))
            items.push(['此處圖層', layerItems(indices)], null);
        if (l && !l.locked && ['dice', 'note', 'dialogue'].includes(l.kind))
            items.push(...styleOptions(l), null);
        if (l?.kind === 'dice') items.push(['只傳骰圖', () => editor.shareRoll(l)]);
        items.push(
            ['剪下', canCopy && !l.locked && (() => copy(true)), 'Ctrl+X'],
            ['複製', canCopy && (() => copy()), 'Ctrl+C'],
            ['貼上', clipboard ? paste : pasteImage, 'Ctrl+V'],
            ['貼上圖片', pasteImage],
            ['新增圖層', editor.addMenu],
            [selection.hasArea ? '透過拷貝的圖層' : '複製圖層', canCopy && duplicate, 'Ctrl+J'],
            ['選取範圍', selection.options(l, editor.images())],
            null,
            ['自由變形', l?.visible && !l.locked && transform.free, 'Ctrl+T'],
            ['變形', l?.visible && !l.locked && transform.options()],
        );
        if (l) {
            const below = layers()[i - 1];
            items.push(
                [
                    '像素與合併',
                    [
                        ['轉為像素圖層', l.visible && !l.locked && (() => editor.flatten(1))],
                        [
                            '向下合併',
                            l.visible &&
                                !l.locked &&
                                below?.visible &&
                                !below.locked &&
                                (() => editor.flatten(2)),
                        ],
                    ],
                ],
                [
                    '混合模式',
                    !l.locked &&
                        blends.map((value, n) => [
                            blendNames[n],
                            () => edit(l, { blend: value }),
                            '',
                            (l.blend || blends[0]) === value,
                        ]),
                ],
                [
                    '排列',
                    !l.locked && [
                        ['移至最上層', i < last && (() => editor.reorder(i, last))],
                        ['向上移', i < last && (() => editor.reorder(i, i + 1))],
                        ['向下移', i > 0 && (() => editor.reorder(i, i - 1))],
                        ['移至最下層', i > 0 && (() => editor.reorder(i, 0))],
                    ],
                ],
                ['重新命名', !l.locked && (() => editor.rename(l))],
                [l.visible ? '隱藏' : '顯示', () => edit(l, { visible: !l.visible })],
                ['鎖定圖層', () => edit(l, { locked: !l.locked }), '', !!l.locked],
                ['刪除圖層', !l.locked && editor.remove, 'Del'],
            );
        }
        items.push(null, ['場景名稱', titleItems()]);
        popup(event, l?.name || current().name, items);
    }
    document.querySelector('.desk').addEventListener('contextmenu', (e) => {
        if (e.target.closest('input, select, textarea')) return;
        const card = e.target.closest('.scene');
        if (card) editor.go([...$('timeline').children].indexOf(card));
        stageMenu(e);
    });
    document.querySelector('.pagehead').addEventListener('contextmenu', (event) => open(event));
    $('showDesk').addEventListener('contextmenu', stageMenu);
    const skip = (e) =>
        e.defaultPrevented ||
        e.isComposing ||
        editor.busy() ||
        e.target.isContentEditable ||
        e.target.closest('input:not(#toolStrip input[type=range]), textarea, select, dialog:not(#show)') ||
        document.querySelector('dialog[open]:not(#show)') ||
        String(globalThis.getSelection());
    document.addEventListener(
        'keydown',
        run((e) => {
            if (skip(e)) return;
            const key = e.key.toLowerCase();
            if (key === 'enter' && transform.active && !e.target.closest('#toolStrip button')) {
                e.preventDefault();
                done();
                editor.props();
                return;
            }
            if (key === 'escape' && (transform.active || selection.active)) {
                e.preventDefault();
                if (transform.active) transform.cancel();
                else done();
                return;
            }
            const l = chosen();
            if (e.target.closest('#toolStrip input')) return;
            if (!e.ctrlKey && !e.metaKey) {
                if (key === 'delete' && l && !l.locked && !selection.active) editor.remove();
                return;
            }
            if (key === 'v' && preferLayer) {
                e.preventDefault();
                return paste();
            }
            if (!['x', 'c', 'j', 't', 'd'].includes(key)) return;
            e.preventDefault();
            closePopup();
            if (key === 'd') return done();
            if (!l) return;
            if (key === 'j') return duplicate();
            if (key === 't') return e.altKey && e.shiftKey ? transform.again() : transform.free();
            return copy(key === 'x');
        }),
    );
    document.addEventListener(
        'paste',
        run((event) => {
            if (skip(event)) return;
            const image = [...event.clipboardData.files].find((f) => f.type.startsWith('image/'));
            if (!image && !clipboard) return;
            event.preventDefault();
            return image ? editor.image(image) : paste();
        }),
    );
    return {
        open,
        done,
        changeLayer: transform.close,
        down(event) {
            return selection.active ? selection.down(event) : transform.down(event);
        },
        move(event) {
            return selection.active ? selection.move(event) : transform.move(event);
        },
        end() {
            return selection.active ? selection.end() : transform.end();
        },
        refresh() {
            if (current() !== scene || dimensions !== stage.width) {
                closePopup();
                done();
                selection.reset();
                scene = current();
                dimensions = stage.width;
            }
            transform.refresh();
        },
    };
}
