import { labelText as t } from './locale.mjs';
import { $, run, toast } from './ui.mjs';
import { titleMenu } from './title.mjs';
import { popup, closePopup } from './popup.mjs';
import { createSelection } from './selection.mjs';
import { createTransform } from './transform.mjs';
import { blends } from './geometry.mjs';
import { alignmentItems } from './layer-panel.mjs';
import { positions, translated, reorderStack } from './layer-stack.mjs';
import { readClipboard, transferData } from './imports.mjs';
import { isMedia, mediaMenu } from './media.mjs';
import { styleClipboard } from './layer-style.mjs';
import { initShortcuts, fitLayer } from './shortcuts.mjs';
import { W, H } from './scene.mjs';
import { diceFlags, diceOnly } from './roll.mjs';

export const blendNames = ['正常', '色彩增值', '濾色', '覆蓋', '柔光', '差值'];

export function initLayerTools(editor) {
    const { chosen, layers, select, current, point, edit, stop } = editor;
    const stage = $('stage');
    const styles = styleClipboard(editor);
    const shortcut = initShortcuts(editor, styles);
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
    function done() {
        selection.close();
        transform.close();
    }
    const multiple = () => editor.selection().indices.length > 1;
    const locked = () => editor.selectedLayers().some((l) => l.locked);
    const parts = () => editor.selectedLayers().map((layer) => ({ layer, data: editor.asset(layer.asset) }));
    async function copy(cut = false) {
        const layer = chosen();
        if (!layer || (cut && locked())) return;
        if (selection.active) {
            if (!selection.hasArea || !layer.visible) return;
            clipboard = [await selection.pixels(cut ? 'cutClipboard' : 'clipboard', layer, editor.images())];
            preferLayer = true;
            toast(t(cut ? '已剪下選區' : '已複製選區'));
            return;
        }
        clipboard = structuredClone(parts());
        preferLayer = true;
        if (cut) editor.remove();
        toast(t(cut ? '已剪下圖層' : '已複製圖層'));
    }
    function duplicate() {
        const layer = chosen();
        if (!layer) return;
        if (!selection.active) return editor.paste(parts());
        if (selection.hasArea && layer.visible) return selection.pixels('copy', layer, editor.images());
    }
    function paste() {
        if (clipboard) return editor.paste(clipboard);
    }
    async function pasteSystem() {
        return editor.imports.insert(await readClipboard());
    }
    function sources() {
        return [
            '素材與直播',
            [
                ['匯入素材', editor.imports.browse, 'Ctrl+I'],
                ['從系統貼上', pasteSystem, 'Ctrl+Shift+V'],
                ['字幕', editor.addCaption],
                null,
                ...editor.live.items(),
                null,
                ['快捷鍵', () => $('keyGuide').showModal(), '?'],
            ],
        ];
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
            actions.push(
                ['貼上', clipboard ? paste : pasteSystem, 'Ctrl+V'],
                ['新增圖層', editor.addMenu],
                sources(),
            );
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
                editor.selection().indices.includes(i),
            ];
        });
    }
    const arrangeActions = [
        ['移至最上層', 'front', 'Ctrl+Shift+]'],
        ['向上移', 'up', 'Ctrl+]'],
        ['向下移', 'down', 'Ctrl+['],
        ['移至最下層', 'back', 'Ctrl+Shift+['],
    ];
    function arrangeItems() {
        return arrangeActions.map(([label, action, hint]) => [
            label,
            reorderStack(layers(), editor.selection(), action) && (() => editor.reorder(action)),
            hint,
        ]);
    }
    function endMultiple() {
        editor.endMultiple();
        select(editor.selection().active);
    }
    function groupItems() {
        const { indices } = editor.selection();
        const group = editor.selectedLayers();
        const blocked = locked();
        const visible = group.some((l) => l.visible);
        const contiguous = indices.at(-1) - indices[0] + 1 === indices.length;
        const merge = !blocked && contiguous && group.every((l) => l.visible && l.kind !== 'audio');
        return [
            ['剪下', !blocked && (() => copy(true)), 'Ctrl+X'],
            ['複製', () => copy(), 'Ctrl+C'],
            ['貼上', clipboard ? paste : pasteSystem, 'Ctrl+V'],
            sources(),
            styles.menu(),
            ['複製圖層', duplicate, 'Ctrl+J'],
            null,
            ['對齊選取範圍', !blocked && alignmentItems(editor).map(({ label, action }) => [label, action])],
            ['排列', !blocked && arrangeItems()],
            ['合併所選圖層', merge && (() => editor.flatten(group.length))],
            null,
            [visible ? '隱藏' : '顯示', () => editor.editGroup({ visible: !visible })],
            [blocked ? '解除鎖定' : '鎖定圖層', () => editor.editGroup({ locked: !blocked })],
            ['刪除圖層', !blocked && editor.remove, 'Del'],
            ['結束多選', endMultiple, 'Esc'],
        ];
    }
    function open(event, index, indices = []) {
        stop();
        if (index != null && index >= 0 && !editor.selection().indices.includes(index)) {
            select(index);
        }
        const l = chosen(),
            i = layers().indexOf(l);
        const visual = l?.visible && l.kind !== 'audio' && !l.locked;
        const canCopy = l && (!selection.active || (l.visible && selection.hasArea));
        const items = [];
        if (indices.length > 1 || (selection.active && indices.length === 1 && indices[0] !== i))
            items.push(['此處圖層', layerItems(indices)], null);
        if (multiple()) {
            const title = t('已選圖層') + ' · ' + editor.selection().indices.length;
            return popup(event, title, [...items, ...groupItems()]);
        }
        if (isMedia(l) && l.visible) items.push(['播放控制', mediaMenu(editor.images().get(l.asset))]);
        if (l && !l.locked) {
            if (['portrait', 'model'].includes(l.kind))
                items.push(['說話反應', () => edit(l, { avatar: !l.avatar }), 'V', () => !!l.avatar]);
            if (l.kind === 'video')
                items.push(['填滿畫布', () => edit(l, { fill: !l.fill }), '', () => !!l.fill]);
            if (l.kind === 'caption')
                items.push(
                    [
                        '顯示背景',
                        () => edit(l, { showBackground: l.showBackground === false }),
                        '',
                        () => l.showBackground !== false,
                    ],
                    ['跑馬燈', () => edit(l, { speed: l.speed ? 0 : 95 }), '', () => !!l.speed],
                );
        }
        if (l && !l.locked && ['dice', 'note', 'dialogue'].includes(l.kind))
            items.push(...styleOptions(l), null);
        if (l?.kind === 'dice') items.push(['只傳骰圖', () => editor.shareRoll(l)]);
        items.push(
            ['剪下', canCopy && !l.locked && (() => copy(true)), 'Ctrl+X'],
            ['複製', canCopy && (() => copy()), 'Ctrl+C'],
            ['貼上', clipboard ? paste : pasteSystem, 'Ctrl+V'],
            sources(),
            styles.menu(),
            ['新增圖層', editor.addMenu],
            [selection.hasArea ? '透過拷貝的圖層' : '複製圖層', canCopy && duplicate, 'Ctrl+J'],
            ['選取範圍', l?.kind !== 'audio' && selection.options(l, editor.images())],
            null,
            ['自由變形', visual && transform.free, 'Ctrl+T'],
            ['變形', visual && transform.options()],
            ['符合畫布', visual && (() => fitLayer(editor)), 'Ctrl+Alt+F'],
        );
        if (l) {
            const below = layers()[i - 1];
            items.push(
                [
                    '像素與合併',
                    [
                        ['轉為像素圖層', visual && (() => editor.flatten(1))],
                        [
                            '向下合併',
                            visual &&
                                below?.kind !== 'audio' &&
                                below?.visible &&
                                !below.locked &&
                                (() => editor.flatten(2)),
                        ],
                    ],
                ],
                [
                    '混合模式',
                    l.kind !== 'audio' &&
                        !l.locked &&
                        blends.map((value, n) => [
                            blendNames[n],
                            () => edit(l, { blend: value }),
                            '',
                            (l.blend || blends[0]) === value,
                        ]),
                ],
                [
                    '對齊畫布',
                    visual &&
                        !selection.active &&
                        alignmentItems(editor)
                            .slice(0, 6)
                            .map(({ label, action }) => [label, action]),
                ],
                ['排列', !l.locked && arrangeItems()],
                ['重新命名', !l.locked && (() => editor.rename(l)), 'F2'],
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
    let nudge;
    function finishNudge() {
        if (!nudge) return;
        editor.finishEdit(nudge);
        nudge = null;
        editor.props();
    }
    const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    function moveByKey(e, key) {
        const group = editor.selection();
        if (nudge?.selection !== group) {
            finishNudge();
            nudge = { selection: group, points: positions(editor.selectedLayers()), dx: 0, dy: 0 };
        }
        const [dx, dy] = arrows[key],
            step = e.shiftKey ? 10 : 1;
        nudge.dx += (dx * step * W) / stage.width;
        nudge.dy += (dy * step * H) / stage.height;
        editor.positionLayers(translated(nudge.points, nudge.dx, nudge.dy), nudge);
    }
    document.addEventListener('keyup', (e) => {
        if (e.key.startsWith('Arrow')) finishNudge();
    });
    window.addEventListener('blur', finishNudge);
    const skip = (e) =>
        e.defaultPrevented ||
        e.isComposing ||
        editor.blocked() ||
        e.target.isContentEditable ||
        e.target.closest?.('input:not(#toolStrip input[type=range]), textarea, select, dialog:not(#show)') ||
        document.querySelector('dialog[open]:not(#show)') ||
        String(globalThis.getSelection());
    document.addEventListener(
        'keydown',
        run((e) => {
            const key = e.key.toLowerCase();
            if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyB' && !e.isComposing) {
                e.preventDefault();
                if (!e.repeat) editor.live.blackout();
                return;
            }
            if (skip(e)) return;
            const action = shortcut(e, chosen() && !locked() && !selection.active && !transform.active);
            if (e.defaultPrevented) return action;
            if (editor.busy()) return;
            if (
                key === 'escape' &&
                (multiple() || (editor.picking() && !selection.active && !transform.active))
            ) {
                e.preventDefault();
                return endMultiple();
            }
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
            const editable = l && !locked() && !selection.active && !transform.active;
            if (!e.ctrlKey && !e.metaKey) {
                if (key === 'delete' && editable) editor.remove();
                if (editable && !e.altKey && Object.hasOwn(arrows, key)) {
                    e.preventDefault();
                    moveByKey(e, key);
                }
                return;
            }
            if (editable && !e.altKey && ['BracketLeft', 'BracketRight'].includes(e.code)) {
                e.preventDefault();
                const up = e.code === 'BracketRight';
                if (e.shiftKey) return editor.reorder(up ? 'front' : 'back');
                return editor.reorder(up ? 'up' : 'down');
            }
            if (key === 'v' && !e.shiftKey && preferLayer) {
                e.preventDefault();
                return paste();
            }
            if (!['x', 'c', 'j', 't', 'd'].includes(key)) return;
            e.preventDefault();
            closePopup();
            if (key === 'd') return multiple() ? endMultiple() : done();
            if (!l) return;
            if (key === 'j') return duplicate();
            if (key === 't' && (multiple() || l.kind === 'audio')) return;
            if (key === 't') return e.altKey && e.shiftKey ? transform.again() : transform.free();
            return copy(key === 'x');
        }),
    );
    document.addEventListener(
        'paste',
        run((event) => {
            if (skip(event)) return;
            const input = transferData(event.clipboardData);
            if (!input && !clipboard) return;
            event.preventDefault();
            closePopup();
            useSystemClipboard();
            return input ? editor.imports.insert(input) : paste();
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
