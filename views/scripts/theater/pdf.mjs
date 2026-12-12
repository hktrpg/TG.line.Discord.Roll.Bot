import { $, node } from './ui.mjs';
import { labelText as t } from './locale.mjs';

const base = '/theater-pdf/';

// Render one page at a time. Only the chosen bitmap becomes a project asset.
export async function pdfPage(file) {
    if (file.size > 32 * 1024 ** 2) throw new Error(t('PDF 上限為 32 MiB。'));
    const pdf = await import('/theater-pdf/pdf.min.mjs');
    pdf.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
    const task = pdf.getDocument({
        data: new Uint8Array(await file.arrayBuffer()),
        isEvalSupported: false,
        maxImageSize: 24_000_000,
        cMapUrl: base + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: base + 'standard_fonts/',
        wasmUrl: base + 'wasm/',
    });
    try {
        const doc = await task.promise;
        return await choosePage(doc);
    } catch (error) {
        if (error.name === 'PasswordException') throw new Error(t('請先解除 PDF 密碼保護。'));
        throw error;
    } finally {
        await task.destroy();
    }
}
function choosePage(doc) {
    const dialog = $('pdfPicker'),
        preview = $('pdfPreview'),
        pageNo = $('pdfPage'),
        prev = $('pdfPrev'),
        next = $('pdfNext'),
        add = $('pdfAdd');
    const events = new AbortController();
    const on = (el, key, fn) => el.addEventListener(key, fn, { signal: events.signal });
    $('pdfTotal').textContent = '/ ' + doc.numPages;
    pageNo.max = doc.numPages;
    preview.replaceChildren();
    dialog.showModal();
    return new Promise((resolve, reject) => {
        let result = null;
        async function draw(n) {
            const number = Math.max(1, Math.min(doc.numPages, Math.floor(n) || 1));
            pageNo.value = number;
            add.disabled = prev.disabled = next.disabled = pageNo.disabled = true;
            try {
                const page = await doc.getPage(number);
                if (events.signal.aborted) return;
                const { width, height } = page.getViewport({ scale: 1 });
                const viewport = page.getViewport({ scale: 1440 / Math.max(width, height) });
                const canvas = node('canvas');
                canvas.width = Math.ceil(viewport.width);
                canvas.height = Math.ceil(viewport.height);
                await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
                page.cleanup();
                if (events.signal.aborted) return;
                preview.replaceChildren(canvas);
                add.disabled = pageNo.disabled = false;
                prev.disabled = number === 1;
                next.disabled = number === doc.numPages;
            } catch (error) {
                if (events.signal.aborted) return;
                reject(error);
                dialog.close();
            }
        }
        on(prev, 'click', () => draw(pageNo.valueAsNumber - 1));
        on(next, 'click', () => draw(pageNo.valueAsNumber + 1));
        on(pageNo, 'change', () => draw(pageNo.valueAsNumber));
        on(add, 'click', () => {
            result = { page: pageNo.value, data: preview.firstChild.toDataURL('image/webp', 0.93) };
            dialog.close();
        });
        on(dialog, 'close', () => {
            events.abort();
            preview.replaceChildren();
            resolve(result);
        });
        draw(1);
    });
}
