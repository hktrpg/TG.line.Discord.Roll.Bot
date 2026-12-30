'use strict';

const { OFF, PAUSED, requireSafe, patch } = require('../../utils/env/document');

const { endpointKey } = require('../../utils/env/openai');
const aiKey = /^OPENAI_SECRET_[1-9]\d?$/;
const voice = ['HKVOICE_CF_ACCOUNT', 'HKVOICE_CF_TOKEN'];
const groups = [
    { label: 'OpenAI', gate: 'OPENAI_SWITCH', needs: [], match: /^(?:OPENAI_|OPENROUTER_|AI_MODEL_)/,
        hint: '停用會收起開關及使用中的密鑰，防止 Worker 繞過開關。' },
    { label: 'Voice 語音 AI', gate: 'HKVOICE_AI', needs: voice, match: /^HKVOICE_/,
        hint: '只設定轉錄與摘要。語音原型須另行載入私人檔案。' },
    { label: 'Discord', needs: ['DISCORD_CHANNEL_SECRET'], match: /^DISCORD/,
        hint: '停用只改密鑰名稱。重新啟用後沿用原值。' },
    { label: 'Telegram', needs: ['TELEGRAM_CHANNEL_SECRET'], match: /^TELEGRAM/,
        hint: '啟用前先填入 Bot 的密鑰。' },
    { label: 'LINE', needs: ['LINE_CHANNEL_ACCESSTOKEN', 'LINE_CHANNEL_SECRET'], match: /^LINE/,
        hint: '兩個欄位都已填寫才可啟用。' },
    { label: 'WhatsApp', gate: 'WHATSAPP_SWITCH', needs: [], match: /^(?:WHATSAPP|WWEBJS)/,
        hint: '此開關只看有沒有值。填入 FALSE 也會啟用。' },
    { label: 'Web 網站', gate: 'CREATEWEB', needs: [], match: /^(?:CREATEWEB|WWW|WEB_|PORT$|mongoURL)/,
        hint: '啟動網站另需 mongoURL。請先核對資料庫設定。' },
    { label: 'Plurk', gate: 'PLURK_SWITCH', needs: ['PLURK_APPKEY', 'PLURK_APPSECRET', 'PLURK_TOKENKEY', 'PLURK_TOKENSECRET'],
        match: /^PLURK/, hint: '啟用前須填妥四個欄位。' },
    { label: '其他設定', match: /.*/, needs: [],
        hint: '可管理 CSE 和 JDoodle 密鑰。系統、安全及未識別欄位只供檢視。' }
];
const [openai, speech] = groups;
const web = groups.find(group => group.gate === 'CREATEWEB');
const other = groups.at(-1);
const extra = ['CSE_API_KEY', 'CSE_ID', 'JDOODLE_CLIENT_ID', 'JDOODLE_CLIENT_SECRET'];
const known = [...groups.flatMap(g => [g.gate, ...g.needs]).filter(Boolean), ...extra, 'HKVOICE_SUMMARY', 'HKVOICE_TEST_ONLY', 'HKVOICE_BOT_TOKEN', 'OPENAI_SECRET_1', 'OPENAI_BASEPATH',
        'SESSION_SECRET', 'ENCRYPTION_KEY', 'API_SECRET'];

function groupFor(key) {
    return groups.find(g => g.match.test(key) || g.match.test(key.toUpperCase()));
}
function catalog(template) {
    const names = [...template.matchAll(/^[ \t]*#?[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*=/gm)].map(m => m[1]);
    return new Set(names);
}
function keysOf(doc, template) {
    const keys = new Set([...known, ...doc.rows.map(r => r.key), ...template]);
    const next = Array.from({ length: 99 }, (_, i) => 'OPENAI_SECRET_' + (i + 1))
        .find(key => !doc.lookup(key).filled && !doc.lookup(key).conflict);
    if (next) keys.add(next);
    return [...keys];
}
function credential(key) {
    return aiKey.test(key) || extra.includes(key) || groupFor(key).needs.includes(key);
}
function fields(doc, group) {
    if (group !== openai) return group.needs;
    return [...new Set(doc.rows.map(r => r.key.toUpperCase()).filter(k => aiKey.test(k)))];
}
function on(doc, key, legacy = false) {
    const { row, active } = doc.lookup(key);
    return active && (row.value === 'YES' || (!legacy && row.value === 'TRUE'));
}
function state(doc, group, legacy = false) {
    if (group === other) return { label: '按項檢視' };
    const keys = fields(doc, group);
    const all = group.gate ? [group.gate, ...keys] : keys;
    if (all.some(k => doc.lookup(k).conflict)) return { label: '名稱衝突', conflict: true };
    const available = keys.map(k => doc.lookup(k).active);
    const ready = group === openai ? available.some(Boolean) : available.every(Boolean) &&
        (group !== web || doc.lookup('mongoURL').active);
    const enabled = group === speech ? on(doc, group.gate, legacy) :
        group.gate ? doc.lookup(group.gate).active : ready;
    const partial = !enabled && available.some(Boolean);
    const label = enabled ? (ready ? '已啟用' : '啟用 · 缺值') :
        partial ? (group === openai ? 'Worker 可用' : '未啟用 · 有值') : all.some(k => doc.lookup(k).filled) ? '已停用' : '未設定';
    return { enabled, partial, label };
}

function keyStatus(doc, key, legacy = false) {
    const { row, conflict, active, filled } = doc.lookup(key);
    if (conflict) return '名稱衝突';
    if (!filled) return '未填寫';
    if (!active) return row.prefix === PAUSED ? '單獨停用' : '已保留';
    if (['HKVOICE_AI', 'HKVOICE_SUMMARY'].includes(key)) return on(doc, key, legacy) ? '開關已開' : '開關已關';
    return '已填寫';
}

function routeFor(doc, slot) {
    const group = endpointKey(slot);
    const target = doc.lookup(group);
    const fallback = doc.lookup('OPENAI_BASEPATH');
    if (target.conflict || (!target.active && fallback.conflict)) return { conflict: true };
    if (target.active) return { label: group, value: target.row.value };
    if (fallback.active) return { label: 'OPENAI_BASEPATH', value: fallback.row.value };
    return { label: 'OpenAI 預設端點', value: 'https://api.openai.com/v1' };
}

function audit(doc, template, legacy = false) {
    const names = new Set(doc.rows.map(r => r.key));
    const canonical = new Set([...known, ...template]);
    const collisions = [...doc.entries.values()].filter(([first, ...more]) =>
        more.length > 0 || (first.key.toUpperCase() !== first.key &&
        (canonical.has(first.key.toUpperCase()) || aiKey.test(first.key.toUpperCase()))));
    const missing = [...names].filter(k => !template.has(k));
    const parked = doc.rows.filter(r => r.prefix).length;
    const notes = [
        '共 ' + doc.rows.length + ' 行設定，' + names.size + ' 個名稱，' + parked + ' 行已保留停用。',
        '有 ' + collisions.length + ' 組名稱衝突，' + missing.length + ' 個名稱未列於 .env.copy。',
        '尾隨底線 ' + [...names].filter(k => k.endsWith('_')).length + ' 個，工具不會自行改名。',
        '保留 ' + doc.ignored.length + ' 行未解析文字。' + (doc.ignored.length > 0 ? '行號 ' + doc.ignored.slice(0, 10).join(', ') : '')
    ];
    for (const list of collisions) {
        notes.push('重複或大小寫衝突  ' + list[0].key + '  ·  已鎖定');
    }
    for (const group of groups) {
        if (group.gate && group !== speech && doc.lookup(group.gate).active &&
            /^(?:false|off|0|no)$/i.test(doc.lookup(group.gate).row.value)) {
            notes.push(group.gate + '  ·  非空字串仍會啟用，請用「停用」。');
        }
    }
    if (state(doc, openai).partial) notes.push('OpenAI 仍有可用密鑰，Worker 可繞過開關。');
    if (on(doc, 'HKVOICE_SUMMARY', legacy) && !on(doc, 'HKVOICE_AI', legacy)) notes.push('摘要須先啟用語音轉錄才會生效。');
    if (doc.rows.some(r => /^(?:AI_MODEL_|OPENAI_SECRET_|OPENAI_BASEPATH_)/.test(r.key))) {
        notes.push('模型、額度與密鑰共 ' + doc.rows.filter(r => /^(?:AI_MODEL_|OPENAI_SECRET_|OPENAI_BASEPATH_)/.test(r.key)).length + ' 個欄位，數字額度不屬於密鑰。');
    }
    for (const row of doc.rows) {
        if (!aiKey.test(row.key) || !row.value) continue;
        const slot = Number(row.key.slice('OPENAI_SECRET_'.length));
        const route = routeFor(doc, slot);
        const suffix = row.prefix ? '（停用中）' : '';
        const label = route.conflict ? '端點名稱衝突，請先核對' : route.label;
        notes.push('OpenAI #' + slot + suffix + ' → ' + label);
        if (slot % 10 === 0 && !route.conflict && route.value !== routeFor(doc, slot + 1).value) {
            notes.push('#' + slot + ' 與舊版端點不同，請先核對供應商再啟動。');
        }
    }
    return notes;
}

function plan(doc, action, options = {}) {
    const { kind, key, value, confirmation } = action;
    const group = action.group || groupFor(key);
    const changes = [];
    const flag = (name, enabled) => ({ key: name, value: enabled ? (options.legacy ? 'YES' : 'TRUE') : 'FALSE', flag: true });
    const info = state(doc, group, options.legacy);
    if (group === speech) requireSafe(!options.repo, '請用 --file 指定版本庫外的私人 voice.env。');
    if (kind === 'group') {
        requireSafe(group !== other && groups.includes(group) && !info.conflict, '開關或必要欄位有衝突，請先檢查。');
        const keys = fields(doc, group);
        const enable = action.enable;
        if (enable) {
            const ready = k => {
                const item = doc.lookup(k);
                return item.filled && item.row.prefix !== PAUSED;
            };
            requireSafe(group === openai ? keys.some(ready) : keys.every(ready),
                '請先填妥必要欄位，並確認密鑰沒有被單獨停用。');
            if (group === web) requireSafe(doc.lookup('mongoURL').active, '請先配置 mongoURL。');
            if (group === speech) {
                for (const k of voice) validate(k, doc.lookup(k).row.value);
            }
        }
        for (const k of keys) {
            const { row, active } = doc.lookup(k);
            if (enable && row?.prefix === OFF) changes.push({ key: k });
            if (!enable && active) changes.push({ key: k, prefix: OFF });
        }
        if (group === speech) {
            if (on(doc, group.gate, options.legacy) !== enable || (!enable && on(doc, group.gate))) {
                changes.push(flag(group.gate, enable));
            }
        }
        else if (group.gate) {
            const { row, filled, active } = doc.lookup(group.gate);
            if (enable && !filled) changes.push({ key: group.gate, value: 'TRUE' });
            else if (enable && row?.prefix === OFF) changes.push({ key: group.gate });
            else if (!enable && active) changes.push({ key: group.gate, prefix: OFF });
        }
    } else if (kind === 'summary') {
        requireSafe(group === speech && (!action.enable || on(doc, 'HKVOICE_AI', options.legacy)), '請先啟用語音轉錄。');
        changes.push(flag('HKVOICE_SUMMARY', action.enable));
    } else {
        requireSafe(credential(key) && groupFor(key) === group, '這項設定只供檢視。');
        const { row, filled, conflict } = doc.lookup(key);
        requireSafe(!conflict, '名稱衝突。請先核對重複欄位。');
        if (kind === 'input') {
            requireSafe(!filled, '已有值，不能直接覆蓋。');
            validate(key, value);
            changes.push({ key, value, prefix: group === other || (group === openai && info.enabled) ? PAUSED : OFF });
        } else if (kind === 'remove') {
            changes.push({ key, remove: true });
        } else {
            requireSafe(kind === 'toggle' && filled && (aiKey.test(key) || group === other), '請在功能頁啟用或停用。');
            changes.push({ key, prefix: row.prefix === PAUSED ?
                (group === other || info.enabled ? '' : OFF) : PAUSED });
        }
    }
    const next = patch(doc, changes, confirmation);
    if (group === openai) {
        for (const row of next.rows) {
            if (!aiKey.test(row.key) || !next.lookup(row.key).active) continue;
            if (!action.enable && doc.lookup(row.key).active) continue;
            const slot = Number(row.key.slice('OPENAI_SECRET_'.length));
            requireSafe(!routeFor(next, slot).conflict, '端點名稱有衝突，請按 A 核對後再啟用。');
        }
    }
    return { doc: next, changes };
}

function validate(key, value) {
    if (key === voice[0]) requireSafe(/^[\da-f]{32}$/i.test(value), 'Account ID 須為 32 位十六進制字元。');
    if (key === voice[1]) requireSafe(/^[\w.=-]{1,256}$/.test(value), 'Token 格式不符合 Voice 原型要求。');
    requireSafe(typeof value === 'string' && !/\s/.test(value), '密鑰不可包含空格或換行。');
}

module.exports = { groups, openai, speech, other, groupFor, catalog, keysOf, credential, state, on, keyStatus, audit, plan };
