import { $, node } from './ui.mjs';
import { labelText as t } from './locale.mjs';
import { closePopup } from './popup.mjs';
import { isMedia, mediaCommands } from './media.mjs';
import { dimensions, transformDefaults } from './geometry.mjs';

const guide = [
    ['Ctrl+I', '匯入素材'],
    ['Ctrl+V', '貼上'],
    ['Ctrl+Shift+V', '從系統貼上'],
    ['Ctrl+C / X / J', '複製、剪下、複製圖層'],
    ['Ctrl+Alt+C / V', '複製樣式、貼上樣式'],
    ['Ctrl+Z / Y', '復原、重做'],
    ['Ctrl+T', '自由變形'],
    ['Ctrl+Alt+F', '符合畫布'],
    ['F2', '重新命名'],
    ['Ctrl+[ / ]', '下移、上移'],
    ['Shift+↑ ↓ ← →', '移動 10 像素'],
    ['Alt+1–9', '切換場景'],
    ['Space', '播放或暫停演出'],
    ['J / K / L', '後退、播放或暫停、前進'],
    ['M', '靜音'],
    ['V', '按住說話'],
    ['Alt+Enter', '同步或定格'],
    ['Alt+B', '黑屏'],
    ['?', '快捷鍵'],
];
export function fitLayer(editor) {
    const l = editor.chosen(),
        box = editor.box();
    if (!box || !l || l.locked) return;
    const [w, h] = dimensions(editor.current());
    const scale = Math.max(20, Math.min(200, Math.floor(100 * Math.min(w / box.w, h / box.h))));
    const fit = l.kind === 'video' ? { fill: false, scale: 100 } : { scale };
    editor.edit(l, { ...transformDefaults, x: 640, y: 360, ...fit });
}
export function initShortcuts(editor, styles) {
    for (const [keys, label] of guide) $('keyList').append(node('dt', keys), node('dd', t(label)));
    const help = () => $('keyGuide').showModal();
    $('shortcuts').addEventListener('click', help);
    return function shortcut(event, editable) {
        const key = event.key.toLowerCase(),
            ctrl = event.ctrlKey || event.metaKey;
        const l = editor.chosen(),
            single = editor.selection().indices.length === 1;
        let action;
        if (ctrl) {
            if (event.altKey && key === 'c') action = styles.copy;
            if (event.altKey && key === 'v') action = styles.paste;
            if (key === 'i' && !event.altKey && !event.shiftKey) action = editor.imports.browse;
            if (key === 'f' && event.altKey && editable && single) action = () => fitLayer(editor);
        } else if (event.altKey) {
            if (key === 'enter') action = editor.live.switchFeed;
            else if (/^[1-9]$/.test(key) && Number(key) <= editor.project().scenes.length)
                action = () => editor.go(Number(key) - 1);
        } else if (key === '?') action = help;
        else if (key === 'f2' && single && editable) action = () => editor.rename(l);
        else if (key === ' ' && !event.target.closest?.('button,summary')) action = editor.play;
        else if (key === 'v') action = () => editor.live.voice.hold(true);
        else if (single && isMedia(l) && l.visible && ['j', 'k', 'l', 'm'].includes(key))
            action = mediaCommands(editor.images().get(l.asset))[key];
        if (!action) return;
        event.preventDefault();
        closePopup();
        if (!event.repeat || key === 'j' || key === 'l') return action();
    };
}
