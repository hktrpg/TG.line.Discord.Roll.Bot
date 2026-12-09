import { labelText as t } from './locale.mjs';
import { $, run, toast } from './ui.mjs';
import { titleOptions } from './title.mjs';
import { popup, closePopup } from './popup.mjs';
import { createSelection } from './selection.mjs';
import { createTransform } from './transform.mjs';
import { blends } from './geometry.mjs';
import { diceFlags, diceOnly } from './roll.mjs';

export const blendNames = ['正常', '色彩增值', '濾色', '覆蓋', '柔光', '差值'];

export function initLayerTools(editor) {
    const { chosen, layers, select, current, point, edit, stop } = editor;
    const stage = $('stage');
    let clipboard, scene, dimensions;
    const transform = createTransform(editor, done);
    const selection = createSelection(stage, point, editor.rasterize, transform.close);
    function done() {
        selection.close();
        transform.close();
    }
    function copy(cut = false) {
        const layer = chosen();
        if (!layer || (cut && layer.locked)) return;
        clipboard = { layer: structuredClone(layer), data: editor.asset(layer.asset) };
        if (cut) editor.remove();
        toast(t(cut ? '已剪下圖層' : '已複製圖層'));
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
            const forced = key === 'showText' && (!l.dice?.length || l.display === 'text');
            return [
                label,
                !forced && (() => edit(l, { [key]: l[key] === false })),
                '',
                forced || l[key] !== false,
            ];
        });
        if (dice) {
            const only = Object.entries(diceOnly).every(([key, value]) => l[key] === value);
            options.unshift([
                '只顯示骰子',
                l.dice.length > 0 &&
                    (() =>
                        edit(l, only ? { showBackground: true, showTitle: true, showText: true } : diceOnly)),
                '',
                only,
            ]);
        }
        return options;
    }
    function open(event, index) {
        stop();
        if (index != null && index >= 0 && index !== layers().indexOf(chosen())) {
            if (!selection.active) done();
            select(index);
        }
        const l = chosen(),
            i = layers().indexOf(l),
            last = layers().length - 1;
        const items = [];
        if (l && !l.locked && ['dice', 'note', 'dialogue'].includes(l.kind))
            items.push(...styleOptions(l), null);
        items.push(
            ['剪下', l && !l.locked && (() => copy(true)), 'Ctrl+X'],
            ['複製', l && (() => copy()), 'Ctrl+C'],
            ['貼上', clipboard ? paste : pasteImage, 'Ctrl+V'],
            ['貼上圖片', pasteImage],
            ['新增圖層', editor.addMenu],
            ['複製圖層', l && (() => editor.duplicate(l)), 'Ctrl+J'],
            ['選取範圍', selection.options(l, editor.images())],
            null,
            ['自由變形', l?.visible && !l.locked && transform.free, 'Ctrl+T'],
            ['變形', l?.visible && !l.locked && transform.options()],
        );
        if (l) {
            const below = layers()[i - 1];
            items.push(
                ['轉為像素圖層', l.visible && !l.locked && (() => editor.flatten(1))],
                [
                    '向下合併',
                    l.visible && !l.locked && below?.visible && !below.locked && (() => editor.flatten(2)),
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
        const titles = Object.entries(titleOptions).map(([key, [values, labels]]) => [
            key === 'titleStyle' ? '樣式' : '位置',
            values.map((value, n) => [
                labels[n],
                () => edit(current(), { [key]: value }),
                '',
                (current()[key] ?? values[0]) === value,
            ]),
        ]);
        items.push(null, [
            '場景名稱',
            [['重新命名', () => editor.rename(current())], ...titles, ['文字顏色', editor.titles]],
        ]);
        popup(event, l?.name || current().name, items);
    }
    document.querySelector('.desk').addEventListener('contextmenu', (e) => {
        if (e.target.closest('input, select, textarea')) return;
        const card = e.target.closest('.scene');
        if (card) editor.go([...$('timeline').children].indexOf(card));
        open(e, e.target === stage && !selection.active ? editor.hit(e) : null);
    });
    document.querySelector('.pagehead').addEventListener('contextmenu', (event) => open(event));
    $('showDesk').addEventListener('contextmenu', (e) => open(e, selection.active ? null : editor.hit(e)));
    const skip = (e) =>
        e.defaultPrevented ||
        e.isComposing ||
        editor.busy() ||
        e.target.isContentEditable ||
        e.target.closest('input, textarea, select, dialog:not(#show)') ||
        document.querySelector('dialog[open]:not(#show)') ||
        String(globalThis.getSelection());
    document.addEventListener(
        'keydown',
        run((e) => {
            if (skip(e)) return;
            const key = e.key.toLowerCase();
            if (key === 'escape' && (transform.active || selection.active)) {
                e.preventDefault();
                done();
                return;
            }
            const l = chosen();
            if (!e.ctrlKey && !e.metaKey) {
                if (key === 'delete' && l && !l.locked && !selection.active) editor.remove();
                return;
            }
            if (key === 'v') return; // Native paste also carries images copied outside the studio.
            if (!['x', 'c', 'j', 't', 'd'].includes(key)) return;
            e.preventDefault();
            closePopup();
            if (key === 'd') return done();
            if (!l) return;
            if (key === 'j') return editor.duplicate(l);
            if (key === 't') return e.altKey && e.shiftKey ? transform.again() : transform.free();
            copy(key === 'x');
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
