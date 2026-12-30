'use strict';

const { patch, requireSafe } = require('./document');
const { openFile } = require('./storage');

// No precedence guesses for keys that may protect existing data. A disabled,
// ambiguous or explicitly blank assignment must never trigger key rotation.
function existing(doc, key) {
    const { row, conflict } = doc.lookup(key);
    requireSafe(!conflict && !row?.prefix, key + ' 名稱衝突或已停用。請核對設定，原值已保留。');
    if (!row) return;
    requireSafe(row.value.trim().length > 0, key + ' 已留空，請提供原有密鑰或確認首次設定。未自動覆寫。');
    return row.value;
}

// Only callers with verified, fixed key names supply factories. Never write
// process credentials into a file or publish a generated key before readback.
function ensureDefaults(file, factories, env = process.env, optional = []) {
    const keys = Object.keys(factories).filter(key => !env[key]?.trim());
    const load = optional.filter(key => !env[key]);
    if (keys.length === 0 && load.length === 0) return [];
    const session = openFile(file, { startup: true });
    let doc = session.doc;
    const missing = source => keys.filter(key => existing(source, key) === undefined);
    const created = [];
    if (missing(doc).length > 0) {
        doc = session.initialize(current => {
            const wanted = missing(current);
            if (wanted.length === 0) return current;
            const changes = wanted.map(key => ({ key, value: factories[key]() }));
            const next = patch(current, changes);
            requireSafe(next.source.startsWith(current.source), '初始化只能在檔案末尾新增設定。');
            created.push(...wanted);
            return next;
        });
    }
    for (const key of keys) env[key] = existing(doc, key);
    for (const key of load) {
        const { row, active } = doc.lookup(key);
        if (active) env[key] = row.value;
    }
    return created;
}

module.exports = { existing, ensureDefaults };
