'use strict';

// Edit source spans only. Never import the bot, load dotenv or serialise a map.
const OFF = 'HKTRPG_OFF__';
const PAUSED = 'HKTRPG_PAUSED__';
const namePattern = /^[A-Za-z_][\w.-]*$/;

class Problem extends Error {}
function requireSafe(ok, message) {
    if (!ok) throw new Problem(message);
}

function keyInfo(name) {
    const prefix = [OFF, PAUSED].find(p => name.startsWith(p)) || '';
    return { prefix, key: name.slice(prefix.length) };
}

function parse(source) {
    requireSafe(!source.includes('\0') && !/[\u2028\u2029]|\r(?!\n)/.test(source), '檔案包含不支援的字元或換行，已停止。');
    const entries = new Map();
    const rows = [];
    const ignored = [];
    const line = /[^\r\n]*(?:\r?\n|$)/y;
    let lastIgnored = 0;
    let lineNumber = 1;
    let start = source.startsWith('\uFEFF') ? 1 : 0;
    while (start < source.length) {
        line.lastIndex = start;
        const raw = line.exec(source)[0];
        const end = line.lastIndex;
        if (/^[ \t]*(?:#|[\r\n]|$)/.test(raw)) {
            start = end;
            continue;
        }
        // Preserve standalone notes ignored by dotenv. Never display their content.
        if (!/[=:'"\u0060]/.test(raw)) {
            lineNumber += source.slice(lastIgnored, start).split('\n').length - 1;
            ignored.push(lineNumber);
            lastIgnored = start;
            start = end;
            continue;
        }
        const header = /^([ \t]*(?:export[ \t]+)?)([A-Za-z_][\w.-]*)[ \t]*=[ \t]*/.exec(raw);
        const invalid = '有無法安全解析的設定，已停止。請檢查引號、等號或多行內容。';
        requireSafe(header, invalid);
        const [, indent, name] = header;
        const { key, prefix } = keyInfo(name);
        requireSafe(namePattern.test(key) && !keyInfo(key.toUpperCase()).prefix &&
            prefix === keyInfo(name.toUpperCase()).prefix, invalid);
        const pos = start + header[0].length;
        const quote = source[pos];
        requireSafe(!/[^\S\r\n]/u.test(quote || ''), invalid);
        let stop, next, value, suffix;
        if (quote && ['"', "'", '\u0060'].includes(quote)) {
            stop = pos + 1;
            while (stop < source.length && source[stop] !== quote) {
                if (source[stop] === '\\' && source[stop + 1] === quote) stop++;
                stop++;
            }
            requireSafe(stop < source.length, invalid);
            value = source.slice(pos + 1, stop++);
            line.lastIndex = stop;
            suffix = line.exec(source)[0];
            requireSafe(/^[ \t]*(?:#[^\r\n]*)?(?:\r?\n)?$/.test(suffix), invalid);
            next = line.lastIndex;
        } else {
            value = source.slice(pos, end).split('#', 1)[0].trimEnd();
            stop = pos + value.length;
            suffix = source.slice(stop, end);
            next = end;
        }
        const entry = { key, prefix, name, start, next, at: start + indent.length, pos, stop, value, suffix };
        rows.push(entry);
        const folded = key.toUpperCase();
        if (!entries.has(folded)) entries.set(folded, []);
        entries.get(folded).push(entry);
        start = next;
    }
    function lookup(key) {
        const matches = entries.get(key.toUpperCase()) || [];
        const row = matches[0];
        const conflict = matches.length > 1 || Boolean(row && row.key !== key);
        const filled = Boolean(row && row.value);
        const active = filled && !row.prefix && !conflict;
        return { row, conflict, filled, active };
    }
    return { source, rows, entries, ignored, lookup };
}

function encode(value) {
    requireSafe(typeof value === 'string' && value.length <= 8192 && value.trim() &&
        !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value), '請輸入單行、非空白的值，最多 8192 個字元。');
    if (!/[\s#'"\u0060]/.test(value)) return value;
    for (const quote of ["'", '"', '\u0060']) {
        if (!value.includes(quote) && !value.endsWith('\\') &&
            !(quote === '"' && /\\[nr]/.test(value))) return quote + value + quote;
    }
    throw new Problem('這個值無法安全加上引號。已取消，原檔不變。');
}

function patch(doc, changes, confirmation) {
    const edits = [];
    const seen = new Set();
    for (const { key, prefix = '', value, remove, flag } of changes) {
        requireSafe(namePattern.test(key) && !keyInfo(key).prefix && !seen.has(key.toUpperCase()) &&
            ['', OFF, PAUSED].includes(prefix), '欄位名稱有衝突。');
        seen.add(key.toUpperCase());
        const { row, conflict, filled } = doc.lookup(key);
        requireSafe(!conflict, '有重複名稱或大小寫衝突，請先核對該項。');
        if (remove) {
            requireSafe(row && changes.length === 1 && confirmation === 'REMOVE KEY ' + key,
                '確認文字不符，沒有移除。');
            const comment = row.suffix.trimStart().startsWith('#') ? row.suffix : '';
            edits.push([row.start, row.next, comment]);
            continue;
        }
        const name = prefix + key;
        if (!row) {
            requireSafe(value !== undefined, '找不到這個欄位。');
            const eol = doc.source.includes('\r\n') ? '\r\n' : '\n';
            const leading = doc.source && !doc.source.endsWith('\n') && !edits.some(e => e[0] === doc.source.length);
            edits.push([doc.source.length, doc.source.length, (leading ? eol : '') + name + '=' + encode(value) + eol]);
            continue;
        }
        if (row.name !== name) edits.push([row.at, row.at + row.name.length, name]);
        if (value !== undefined) {
            const boolean = flag && ['HKVOICE_AI', 'HKVOICE_SUMMARY'].includes(key) &&
                /^(?:TRUE|FALSE|YES|NO)$/i.test(row.value) && ['TRUE', 'YES', 'FALSE'].includes(value);
            requireSafe(!filled || boolean, '已有值。請先用 Remove key 明確移除，才可填入新值。');
            edits.push([row.pos, row.stop, encode(value) + (row.suffix.startsWith('#') ? ' ' : '')]);
        }
    }
    let result = doc.source;
    for (const [a, b, text] of edits.reverse().sort((x, y) => y[0] - x[0])) {
        result = result.slice(0, a) + text + result.slice(b);
    }
    requireSafe(result !== doc.source, '沒有需要儲存的變更。');
    const after = parse(result);
    for (const { key, prefix = '', value, remove } of changes) {
        const { row, conflict } = after.lookup(key);
        requireSafe(!conflict && (remove ? !row : row && row.prefix === prefix &&
            row.value === (value ?? doc.lookup(key).row.value)), '無法無損儲存，已取消。');
    }
    return after;
}

module.exports = { OFF, PAUSED, Problem, requireSafe, parse, patch };
