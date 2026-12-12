import { labelText as t } from './locale.mjs';
import { toast } from './ui.mjs';

// Copy presentation only. Never include a die result, asset, caption, transform or lock.
export function layerStyle(l) {
    const common = { opacity: l.opacity, blend: l.blend || 'source-over', filter: l.filter };
    const panel = { showBackground: l.showBackground !== false, showTitle: l.showTitle !== false };
    let details = {};
    switch (l.kind) {
        case 'caption':
            details = { size: l.size, color: l.color, speed: l.speed, showBackground: panel.showBackground };
            break;
        case 'note':
        case 'dialogue':
            details = { ...panel, box: l.box };
            break;
        case 'dice':
            details = { ...panel, showText: l.showText !== false, style: l.style, display: l.display };
            break;
    }
    return { kind: l.kind, common, details };
}
export function styleClipboard(editor) {
    let saved;
    const canCopy = () => editor.selection().indices.length === 1 && editor.chosen().kind !== 'audio';
    const canPaste = () =>
        saved &&
        editor.selectedLayers().length > 0 &&
        editor.selectedLayers().every((l) => !l.locked && l.kind !== 'audio');
    function copy() {
        if (!canCopy()) return;
        saved = layerStyle(editor.chosen());
        toast(t('已複製圖層樣式'));
    }
    function paste() {
        if (!canPaste()) return;
        const same = editor.selectedLayers().every((l) => l.kind === saved.kind);
        editor.editGroup(same ? { ...saved.common, ...saved.details } : saved.common);
    }
    return {
        copy,
        paste,
        menu: () => [
            '圖層樣式',
            [
                ['複製樣式', canCopy() && copy, 'Ctrl+Alt+C'],
                ['貼上樣式', canPaste() && paste, 'Ctrl+Alt+V'],
            ],
        ],
    };
}
