import { labelText } from './locale.mjs';
export async function openStore() {
    const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('hktrpg-theater-studio', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('drafts');
        req.onsuccess = () => resolve(req.result);
        req.addEventListener('error', () => reject(req.error));
    });
    let revision = 0;
    function transaction(draft) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction('drafts', draft ? 'readwrite' : 'readonly'),
                store = tx.objectStore('drafts');
            const req = store.get('active');
            let record;
            req.onsuccess = () => {
                record = req.result || { revision: 0 };
                if (!draft) return;
                if (record.revision !== revision) {
                    tx.abort();
                    return;
                }
                record = { revision: revision + 1, draft };
                store.put(record, 'active');
            };
            tx.addEventListener('abort', () =>
                reject(new Error(labelText('儲存失敗或其他分頁已更新，請匯出備份。'))),
            );
            tx.oncomplete = () => {
                revision = record.revision;
                resolve(record.draft);
            };
        });
    }
    return { load: () => transaction(), save: transaction };
}
