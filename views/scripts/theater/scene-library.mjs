import { labelText as t } from './locale.mjs';
import { $, download, run } from './ui.mjs';

export function sceneFile(project, scene) {
    const assets = {};
    for (const l of scene.layers)
        if (Object.hasOwn(project.assets, l.asset)) assets[l.asset] = project.assets[l.asset];
    return { version: 1, name: scene.name, assets, scenes: [structuredClone(scene)] };
}

async function openLibrary() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('hktrpg-theater-scenes', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('scenes');
        req.onsuccess = () => resolve(req.result);
        req.addEventListener('error', () => reject(req.error));
    });
}
async function access(mode, operation) {
    const db = await openLibrary();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction('scenes', mode);
            const req = operation(tx.objectStore('scenes'));
            tx.oncomplete = () => resolve(req.result);
            tx.addEventListener('abort', () => reject(tx.error ?? new Error(t('無法讀取場景庫。'))));
        });
    } finally {
        db.close();
    }
}

export function initSceneLibrary(snapshot, insert) {
    const dialog = $('sceneLibrary'),
        list = $('savedScenes'),
        name = $('saveSceneName'),
        message = $('libraryStatus');
    let busy = false;
    function controls() {
        $('saveScene').disabled = busy || !name.value.trim();
        $('loadSavedScene').disabled = busy || list.selectedIndex < 0;
        $('removeSavedScene').disabled = busy || list.selectedIndex < 0;
        $('importScene').disabled = busy;
    }
    async function refresh(selected) {
        const keys = await access('readonly', (s) => s.getAllKeys());
        list.replaceChildren(...keys.map((key) => new Option(key, key)));
        if (keys.length > 0) list.value = keys.includes(selected) ? selected : keys[0];
        controls();
    }
    function task(fn) {
        return async () => {
            if (busy) return;
            busy = true;
            controls();
            message.textContent = '';
            try {
                await fn();
            } catch (error) {
                message.textContent = error.message;
            } finally {
                busy = false;
                controls();
            }
        };
    }
    $('openSceneLibrary').addEventListener('click', () => {
        name.value = snapshot().name;
        dialog.showModal();
        task(() => refresh(name.value))();
    });
    name.addEventListener('input', controls);
    list.addEventListener('change', controls);
    $('saveScene').addEventListener(
        'click',
        task(async () => {
            const key = name.value.trim();
            if (!key) return;
            const data = snapshot();
            data.name = key;
            data.scenes[0].name = key;
            try {
                await access('readwrite', (s) => s.add(data, key));
            } catch (error) {
                if (error.name !== 'ConstraintError') throw error;
                if (!confirm(t('覆寫已儲存的場景？') + ' ' + key)) return;
                await access('readwrite', (s) => s.put(data, key));
            }
            await refresh(key);
            message.textContent = t('場景已儲存。');
        }),
    );
    $('loadSavedScene').addEventListener(
        'click',
        task(async () => {
            const file = await access('readonly', (s) => s.get(list.value));
            await insert(file);
            dialog.close();
        }),
    );
    $('removeSavedScene').addEventListener(
        'click',
        task(async () => {
            const key = list.value;
            if (!confirm(t('刪除已儲存的場景？') + ' ' + key)) return;
            await access('readwrite', (s) => s.delete(key));
            await refresh();
        }),
    );
    $('exportScene').addEventListener(
        'click',
        run(() => {
            const data = snapshot();
            download(
                new Blob([JSON.stringify(data)], { type: 'application/json' }),
                data.name + '.scene.json',
            );
        }),
    );
    const upload = $('sceneFile');
    $('importScene').addEventListener('click', () => {
        upload.value = '';
        upload.click();
    });
    upload.addEventListener(
        'change',
        task(async () => {
            const file = upload.files[0];
            if (!file) return;
            if (file.size > 24 * 1024 ** 2) throw new Error(t('專案超過 24 MiB。'));
            await insert(JSON.parse(await file.text()));
            dialog.close();
        }),
    );
}
