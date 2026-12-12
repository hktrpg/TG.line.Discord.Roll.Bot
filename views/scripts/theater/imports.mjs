import { labelText as t } from './locale.mjs';
import { $, node, run } from './ui.mjs';
import { layer } from './scene.mjs';
import { mediaTypes } from './media.mjs';

const imageTypes = ['image/png', 'image/webp', 'image/jpeg', 'image/avif', 'image/gif', 'image/bmp'];
const extension = (file) => file.name?.split('.').pop().toLowerCase();
const full = (n) => n * 1024 ** 2;
export function captionLayer(text) {
    if (text.length > 2000) throw new Error(t('每段字幕最多 2,000 字，請分段貼上。'));
    return layer('caption', { text, size: 36, speed: 0, color: '#ffffff' });
}
export async function imageData(file) {
    if (!imageTypes.includes(file.type) || file.size > full(8)) throw new Error(t('請選 8 MiB 內的圖片。'));
    const bitmap = await createImageBitmap(file);
    const cv = node('canvas');
    const ratio = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
    cv.width = Math.max(1, Math.round(bitmap.width * ratio));
    cv.height = Math.max(1, Math.round(bitmap.height * ratio));
    cv.getContext('2d').drawImage(bitmap, 0, 0, cv.width, cv.height);
    bitmap.close();
    return cv.toDataURL('image/webp', 0.85);
}
function encode(file, mime) {
    if (file.size > full(12)) throw new Error(t('影音檔案上限為 12 MiB。'));
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => resolve(reader.result));
        reader.addEventListener('error', () => reject(reader.error));
        reader.readAsDataURL(file.slice(0, file.size, mime));
    });
}
export async function filePart(file) {
    const ext = extension(file);
    const name = file.name?.slice(0, 60);
    const asset = (kind, data, opts = {}) => ({
        layer: layer(kind, {
            asset: (kind === 'portrait' ? 'img' : kind) + '-' + crypto.randomUUID(),
            ...(name ? { name } : {}),
            ...opts,
        }),
        data,
    });
    if (ext === 'pdf' || file.type === 'application/pdf') {
        const { pdfPage } = await import('./pdf.mjs');
        const result = await pdfPage(file);
        return (
            result &&
            asset('portrait', result.data, {
                x: 640,
                y: 360,
                name: (name || 'PDF').slice(0, 48) + ' · ' + result.page,
            })
        );
    }
    if (['obj', 'gltf', 'glb', 'vrm'].includes(ext)) {
        const { readModelFile } = await import('./model.mjs');
        return asset('model', await readModelFile(file), {
            yaw: 0,
            pitch: 0,
            avatar: ext === 'vrm',
            motion: true,
        });
    }
    if (imageTypes.includes(file.type)) return asset('portrait', await imageData(file), { x: 640, y: 360 });
    const type = Object.values(mediaTypes).includes(file.type)
        ? file.type
        : Object.hasOwn(mediaTypes, ext)
          ? mediaTypes[ext]
          : null;
    if (type) return asset(type.split('/')[0], await encode(file, type));
    if (['txt', 'md', 'srt', 'vtt'].includes(ext) || file.type === 'text/plain') {
        if (file.size > full(1)) throw new Error(t('每段字幕最多 2,000 字，請分段貼上。'));
        return { layer: captionLayer(await file.text()) };
    }
    throw new Error(t('不支援這種檔案。') + ' ' + (name || file.type));
}

// Treat HTML and URLs as inert text. A pasted link must never load an external resource.
export function transferData(data) {
    const files = [...data.files];
    if (files.length > 0) return { files };
    let text = data.getData('text/plain') || data.getData('text/uri-list');
    if (!text && data.getData('text/html')) {
        const template = node('template');
        template.innerHTML = data.getData('text/html');
        for (const el of template.content.querySelectorAll('style,script,noscript')) el.remove();
        text = template.content.textContent;
    }
    return text?.trim() ? { text } : null;
}
export async function readClipboard() {
    const clipboard = navigator.clipboard;
    try {
        if (clipboard?.read) {
            const files = [];
            let text;
            for (const item of await clipboard.read()) {
                const type = item.types.find(
                    (x) =>
                        imageTypes.includes(x) ||
                        Object.values(mediaTypes).includes(x) ||
                        x === 'application/pdf',
                );
                if (type) files.push(await item.getType(type));
                else if (item.types.includes('text/plain')) {
                    const blob = await item.getType('text/plain');
                    text = await blob.text();
                }
            }
            if (files.length > 0) return { files };
            if (text) return { text };
        } else if (clipboard?.readText) {
            const text = await clipboard.readText();
            if (text) return { text };
        }
    } catch {
        throw new Error(t('請使用 Ctrl+V 貼上，或拖放檔案。'));
    }
    throw new Error(t('請使用 Ctrl+V 貼上，或拖放檔案。'));
}

export function initImports(editor) {
    const picker = $('mediaFile');
    let importing = false;
    async function insert({ files = [], text }) {
        if (importing || editor.blocked()) return;
        editor.stop();
        const origin = editor.current(),
            revision = editor.version(),
            selection = editor.selection();
        if (origin.layers.length + (files.length || 1) > 16) throw new Error(t('每幕最多 16 個圖層。'));
        importing = true;
        $('importMedia').disabled = true;
        try {
            const parts = [];
            let bytes = 0;
            if (text) parts.push({ layer: captionLayer(text) });
            for (const file of files) {
                const part = await filePart(file);
                if (!part) return;
                bytes += part.data?.length || 0;
                if (bytes > 20_000_000) throw new Error(t('專案素材容量不足。'));
                parts.push(part);
            }
            if (
                editor.blocked() ||
                origin !== editor.current() ||
                revision !== editor.version() ||
                selection !== editor.selection()
            )
                throw new Error(t('場景已變更，請重試。'));
            if (parts.length > 0) await editor.paste(parts, { onTop: true });
        } finally {
            importing = false;
            $('importMedia').disabled = false;
        }
    }
    function browse() {
        picker.value = '';
        picker.click();
    }
    $('importMedia').addEventListener('click', browse);
    picker.addEventListener(
        'change',
        run(() => insert({ files: [...picker.files] })),
    );
    for (const el of [document.querySelector('.desk'), $('showDesk')]) {
        const accepts = (e) =>
            !e.target.closest('input,textarea,select,[contenteditable=true]') &&
            !document.querySelector('dialog[open]:not(#show)') &&
            e.dataTransfer.types.some((x) =>
                ['Files', 'text/plain', 'text/html', 'text/uri-list'].includes(x),
            );
        el.addEventListener('dragover', (e) => {
            if (!accepts(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            el.classList.add('dropReady');
        });
        el.addEventListener('dragleave', (e) => {
            if (!el.contains(e.relatedTarget)) el.classList.remove('dropReady');
        });
        el.addEventListener(
            'drop',
            run((e) => {
                el.classList.remove('dropReady');
                if (!accepts(e)) return;
                e.preventDefault();
                const input = transferData(e.dataTransfer);
                if (input) return insert(input);
            }),
        );
    }
    return { insert, browse };
}
