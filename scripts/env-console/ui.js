'use strict';

const { Problem, PAUSED, OFF } = require('../../utils/env/document');
const { groups, openai, speech, other, groupFor, keysOf, credential, state, on, keyStatus, audit, plan } = require('./model');

const safe = text => String(text).replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
function fit(text, width, pad = false) {
    let remaining = Math.max(0, width);
    let value = '';
    for (const c of safe(text)) {
        const cells = /[\u2E80-\u9FFF\uAC00-\uD7FF\uF900-\uFAFF\uFF01-\uFF60]|\p{Extended_Pictographic}/u.test(c) ? 2 : 1;
        if (remaining < cells) {
            value = value.slice(0, -1) + '…';
            break;
        }
        value += c;
        remaining -= cells;
    }
    return value + (pad ? ' '.repeat(remaining) : '');
}

const isForm = page => ['input', 'remove', 'search'].includes(page);
const fieldSort = (doc, key) => (doc.lookup(key).conflict ? -10 : 0) +
    (credential(key) ? -4 : 0) + (doc.lookup(key).filled ? -2 : 0);
function createUI(session, template, options = {}) {
    let doc = session.doc;
    const stack = [{ page: 'home', index: 0 }];
    let buffer = '';
    let notice = '';
    let draft;
    let exists = session.exists;
    let dirty = false;
    let limit = 10;
    const current = () => stack.at(-1);
    const go = (page, data) => {
        stack.push({ page, index: 0, ...data });
        buffer = '';
    };
    const back = () => {
        draft = undefined;
        buffer = '';
        const previous = stack.pop().previous;
        if (previous) {
            session = previous.session;
            doc = previous.doc;
            exists = previous.exists;
        }
    };
    const sorted = () => keysOf(doc, template).sort((a, b) =>
        fieldSort(doc, a) - fieldSort(doc, b) || a.localeCompare(b, 'en', { numeric: true }));
    function preview(action) {
        const result = plan(doc, action, { repo: session.repo, legacy: options.legacy });
        draft = { doc: result.doc, kind: action.kind, group: action.group || groupFor(action.key),
            keys: result.changes.map(c => c.key) };
        if (isForm(current().page)) backFromForm();
        go('preview');
    }
    function backFromForm() {
        buffer = '';
        stack.pop();
    }
    function items() {
        const { page, group, key, query } = current();
        const list = [];
        const add = (title, status = '', select, danger = false) => list.push({ title, status, select, danger });
        const keyRow = k => add(k, keyStatus(doc, k, options.legacy), () => go('key', { key: k, group: groupFor(k) }));
        switch (page) {
        case 'home': {
            for (const [i, g] of groups.entries()) add((i + 1) + '   ' + g.label,
                g === speech && session.repo ? '獨立私人檔' : state(doc, g, options.legacy).label, () => go('group', { group: g }));
            add('A   檢查檔案結構', '唯讀', () => go('audit'));
            add('/   搜尋設定名稱', '', () => go('search'));
            break;
        }
        case 'audit': {
            for (const note of audit(doc, template, options.legacy)) add(note);
            break;
        }
        case 'results': {
            for (const k of sorted()) {
                if (k.toLowerCase().includes(query.toLowerCase()) &&
                    (!stack.some(screen => screen.previous) || groupFor(k) === speech)) keyRow(k);
            }
            if (list.length === 0) add('沒有相符名稱。按 / 重新搜尋。');
            break;
        }
        case 'group': {
            const { enabled, partial, conflict } = state(doc, group, options.legacy);
            const toggle = enable => preview({ kind: 'group', group, enable });
            if (group === speech && session.repo && options.openVoice) {
                add('開啟個人目錄的 hktrpg-voice.env', 'Enter', () => {
                    const next = options.openVoice();
                    if (next.repo) throw new Problem('個人目錄位於版本庫內，請另用 --file。');
                    go('group', { group, previous: { session, doc, exists } });
                    session = next;
                    exists = next.exists;
                    doc = next.doc;
                });
            }
            if (group !== other && !conflict && !(session.repo && group === speech)) {
                add(enabled ? '停用並保留所有密鑰' : '啟用此功能', enabled ? 'Disable' : 'Enable', () => toggle(!enabled));
                if (enabled && group.needs.some(k => doc.lookup(k).row?.prefix === OFF)) {
                    add('啟用已保留的必要欄位', 'Enable', () => toggle(true));
                }
                if (partial) add('收起其餘已填欄位', 'Disable', () => toggle(false));
                if (group === speech) {
                    const summary = on(doc, 'HKVOICE_SUMMARY', options.legacy);
                    add(summary ? '關閉 AI 摘要' : '開放 AI 摘要', '另行計費', () =>
                        preview({ kind: 'summary', key: 'HKVOICE_SUMMARY', enable: !summary }));
                }
            }
            const names = sorted().filter(k => groupFor(k) === group);
            if (group === openai) {
                const empty = names.find(k => credential(k) && !doc.lookup(k).row?.value && !doc.lookup(k).conflict);
                if (empty) add('新增密鑰  ·  ' + empty, 'Input key', () => go('input', { key: empty }));
            }
            for (const k of names) keyRow(k);
            break;
        }
        case 'key': {
            const { row, filled, conflict } = doc.lookup(key);
            if (conflict) add('名稱衝突，請核對原檔的重複欄位。');
            else if (group === speech && session.repo) add('請以 --file 開啟版本庫外的 voice.env。');
            else if (!credential(key)) add(group.gate === key || key === 'HKVOICE_SUMMARY' ?
                '請返回功能頁管理開關。' : '保護欄位，不會自動改值或刪除。', '唯讀');
            else {
                if (!filled) add('輸入新值並保留停用', 'Input key', () => go('input', { key }));
                if (filled && (group === openai || group === other)) {
                    const paused = row.prefix === PAUSED;
                    const resume = group === openai && !state(doc, group, options.legacy).enabled ? '交回功能開關管理' : '啟用此欄位';
                    add(paused ? resume : '單獨停用此欄位', paused ? 'Enable' : 'Disable', () => preview({ kind: 'toggle', key }));
                } else if (filled) {
                    add('返回功能頁管理啟用及停用', '', () => go('group', { group }));
                }
                if (row) add('移除這一項及其值', 'Remove key', () => go('remove', { key }), true);
            }
            add('返回', 'Esc', back);
            break;
        }
        case 'preview': {
            for (const k of draft.keys) add(k, keyStatus(doc, k, options.legacy) + ' → ' +
                (draft.kind === 'remove' ? '移除' : keyStatus(draft.doc, k, options.legacy)), undefined, draft.kind === 'remove');
            break;
        }
        // No default
        }
        return list;
    }
    function save() {
        const removed = draft.kind === 'remove';
        doc = session.save(draft.doc);
        exists = true;
        dirty = true;
        back();
        notice = options.demo ? '已套用示範變更，離開後還原。' :
            (removed ? '已移除指定欄位。' : '已儲存並核對。') + '請重啟相關程序。';
    }
    function handle(key, text = '') {
        notice = '';
        const { page, key: field } = current();
        if (key === 'escape' || key === 'left' && !isForm(page)) {
            back();
            return;
        }
        if (key === 'invalid') {
            if (isForm(page)) back();
            throw new Problem('不接受多行、控制字元或過長的輸入。已取消。');
        }
        if (isForm(page)) {
            if (key === 'backspace') buffer = [...buffer].slice(0, -1).join('');
            else if (key === 'return') {
                if (page === 'search') {
                    const query = buffer;
                    back();
                    go('results', { query });
                } else if (page === 'remove') preview({ kind: 'remove', key: field, confirmation: buffer });
                else preview({ kind: 'input', key: field, value: buffer });
            } else if (text) {
                if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) || buffer.length + text.length > 8192) return handle('invalid');
                buffer += text;
            }
            return;
        }
        if (text === 'q') return back();
        if (page === 'preview' && key === 'save') return save();
        if (page !== 'preview') {
            if (text === '/') return go('search');
            if (text === 'a' && page !== 'audit') return go('audit');
            if (page === 'home' && /^[1-9]$/.test(text)) return go('group', { group: groups[Number(text) - 1] });
        }
        const list = items();
        const item = current();
        const last = list.length - 1;
        if (key === 'up' || text === 'k') item.index = item.index === 0 ? last : item.index - 1;
        if (key === 'down' || text === 'j') item.index = item.index >= last ? 0 : item.index + 1;
        if (key === 'pageup') item.index = Math.max(0, item.index - limit);
        if (key === 'pagedown') item.index = Math.min(last, item.index + limit);
        if (key === 'home') item.index = 0;
        if (key === 'end') item.index = last;
        if (key === 'return' || key === 'right') list[item.index]?.select?.();
    }
    function dispatch(key, text) {
        try { handle(key, text); } catch (error) {
            if (isForm(current()?.page)) back();
            if (current()?.page === 'preview') back();
            notice = error instanceof Problem ? error.message : '操作未能核實。請檢查檔案、權限及暫存檔後重開。';
        }
        return stack.length > 0;
    }
    function render(columns = 90, rows = 25, color = true) {
        const { page, key, group } = current();
        const width = Math.max(20, Math.min(102, columns - 2));
        const paint = (code, text) => color ? '\u001B[' + code + 'm' + text + '\u001B[0m' : text;
        const lines = [];
        const line = (text, code = '37') => lines.push(' ' + paint(code, fit(text, width)));
        const heading = { home: '功能總覽', group: group?.label, key: key, search: '搜尋名稱', results: '搜尋結果',
            audit: '檔案檢查', input: '輸入密鑰', remove: '移除密鑰', preview: '確認變更' };
        const header = options.demo ? '示範 · 不寫檔' : exists ? '檔案設定' : '新檔 · 尚未建立';
        line('HKTRPG   /   ENV     ' + header + '     ' + heading[page], '1;96');
        if (!options.demo) {
            const target = safe(session.file);
            const short = fit(target, width);
            line(short === target ? target : '…' + target.slice(-Math.floor(width / 2) + 1), '90');
        }
        line('─'.repeat(width), '36');
        let help = '↑ ↓ 選擇    Enter 開啟    / 搜尋    A 檢查    Esc 返回';
        if (page === 'home') {
            line('按 1–9 選擇功能。只顯示檔案狀態，未連線驗證。');
            help = '↑ ↓ 選擇    Enter 開啟    / 搜尋    A 檢查    Q 離開';
        }
        if (page === 'group' || page === 'key') {
            if (page === 'key') line(key + '  ·  ' + keyStatus(doc, key, options.legacy), '1;97');
            else line(group.label + '  ·  ' + state(doc, group, options.legacy).label, '1;97');
            if (group === speech) {
                line(session.repo ? '請開啟私人檔案，或以 --file 指定其他位置。' :
                    '獨立原型須另載入此檔，開發試錄模式會關閉 AI。', '93');
                line('開啟轉錄或摘要可能產生費用。開啟值採用 ' + (options.legacy ? 'YES' : 'TRUE') + '。');
            } else line(group.hint);
            if (group === openai) line('按 A 核對密鑰端點。第 10 把屬 01–10，第 11 把屬 11–20。', '93');
        }
        if (page === 'audit') line('只檢查名稱及結構。沒有顯示任何值。');
        if (isForm(page)) {
            help = 'Enter 繼續    Esc 取消    Backspace 退格';
            if (page === 'input') {
                line(key, '1;97');
                line('輸入或貼上單行密鑰。輸入會隱藏，儲存後仍需啟用。');
            } else if (page === 'remove') {
                line('將永久移除此檔的指定欄位，無法由工具復原。', '1;91');
                line('請逐字輸入下列文字，再按 Enter 檢查。');
                line('REMOVE KEY ' + key, '93');
            } else line('輸入名稱的一部分。只搜尋欄位名稱。');
            line('');
            line('  ›   ' + (page === 'search' ? buffer + '▏' : buffer ? '●●●●  已輸入' : '等待輸入 …'), '1;96');
        } else {
            if (page === 'preview') {
                line('請先停止相關 Bot 及 Worker，再確認寫入。', '93');
                line(draft.kind === 'remove' ? '永久移除這一項，工具不保留副本。' :
                    '停用保留原值。外部環境變數仍可能生效。', draft.kind === 'remove' ? '1;91' : '37');
                if (draft.group === speech) line('使用 Cloudflare 轉錄及摘要可能產生費用。', '93');
                help = 'Ctrl+S ' + (options.demo ? '套用示範' : '確認儲存') + '    Esc 取消    ↑ ↓ 檢查';
            }
            const list = items();
            limit = Math.max(1, rows - lines.length - 6);
            const pos = Math.min(current().index, list.length - 1);
            const first = Math.min(Math.max(0, pos - Math.floor(limit / 2)), Math.max(0, list.length - limit));
            line('');
            for (let i = first; i < Math.min(list.length, first + limit); i++) {
                const r = list[i];
                const selected = pos === i;
                const offset = r.status ? Math.min(width - 10, page === 'preview' ? 24 : 16) : 0;
                const title = (selected ? ' ›  ' : '    ') + fit(r.title, width - offset - 4, true);
                const ok = /^(?:已啟用|已填寫|開關已開)$/.test(r.status);
                const warning = /衝突|缺值|Worker|計費|有值/.test(r.status);
                const badge = page === 'home' && i < 8 ? (ok ? '● ' : warning ? '! ' : '○ ') : '';
                const label = fit(badge + r.status, offset, true);
                if (selected) line(title + label, r.danger ? '1;97;41' : '1;30;106');
                else lines.push(' ' + paint(r.danger ? '91' : '37', title) +
                    paint(r.danger ? '91' : ok ? '92' : warning ? '93' : '96', label));
            }
            line((list.length > limit ? '  ' + (pos + 1) + ' / ' + list.length + '    PgUp  PgDn' : ''), '90');
        }
        line('─'.repeat(width), '36');
        line(notice || (dirty && !options.demo ? '已變更，重啟相關程序後生效。' :
            '密鑰不會顯示。只有 Remove key 可以移除。'), notice ? '1;93' : '90');
        line(help, '96');
        return lines.join('\n');
    }
    return { render, dispatch, editing: () => isForm(current()?.page), page: () => current()?.page };
}

module.exports = { createUI };
