'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync, execFile } = require('node:child_process');
const { parseEnv, promisify } = require('node:util');
const { ensureDefaults } = require('../../utils/env/defaults');
const { openAiKeys, describeRoutes } = require('../../utils/env/openai');
const { parse, patch, OFF, PAUSED, Problem } = require('../../utils/env/document');
const { openFile } = require('../../utils/env/storage');
const { plan, state, speech, openai, groups, audit, catalog, keyStatus } = require('./model');
const { createUI } = require('./ui');
const { keyboard, demo } = require('./index');

const discord = groups[2];
const secret = 'DISCORD_CHANNEL_SECRET';
const sample = 'dummy#FakeValue42';
const toggle = (doc, group, enable, options) => plan(doc, { kind: 'group', group, enable }, options).doc;
const input = (doc, key, value) => plan(doc, { kind: 'input', key, value }).doc;
function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hktrpg-env-check-'));
    t.after(() => {
        for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
        fs.rmdirSync(dir);
    });
    return path.join(dir, '.env');
}

test('round trip retains BOM, CRLF, comments, multiline, export, legacy names and no final newline', () => {
    const text = '\uFEFF# 範例\r\n  export ' + secret + '  = "a#b=c"  # note\r\n' +
        'OTHER="first\r\n' + secret + '=hidden\r\nlast"\r\n' + secret + '_=legacy\r\nmemo\r\nA=';
    const doc = parse(text);
    const off = toggle(doc, discord, false);
    assert.equal(off.source, text.replace('export ' + secret, 'export ' + OFF + secret));
    assert.equal(off.rows.length, 4);
    assert.deepEqual(off.ignored, [7]);
    assert.equal(toggle(off, discord, true).source, text);
});

test('duplicate, case and reserved name conflicts fail closed for affected entries', () => {
    for (const other of [secret, secret.toLowerCase(), OFF + secret, PAUSED + secret]) {
        const doc = parse(secret + '=x\n' + other + '=y\nTELEGRAM_CHANNEL_SECRET=z');
        assert.throws(() => toggle(doc, discord, false), Problem);
        assert.match(toggle(doc, groups[3], false).source, /HKTRPG_OFF__TELEGRAM/);
    }
    const mixed = parse('OPENAI_SWITCH=TRUE\nopenai_secret_91=x');
    assert.ok(state(mixed, openai).conflict);
    assert.match(audit(mixed, new Set()).join('\n'), /1 組名稱衝突/);
    assert.throws(() => toggle(mixed, openai, false), Problem);
    for (const malformed of ['hktrpg_off__X=y', OFF + PAUSED + 'Z=a', 'A="bad', 'A="b" other',
        'A=\u00A0"x\n' + secret + '=y"', 'A: unsupported', 'A=x\0B=3']) {
        assert.throws(() => parse(malformed), Problem);
    }
});

test('only single explicit Remove key with exact name may erase a filled credential', () => {
    const doc = parse('A=0\n' + OFF + secret + '=stored # Keep this\nB=2');
    const action = { key: secret, kind: 'remove' };
    assert.throws(() => input(doc, secret, 'overwrite'), Problem);
    assert.throws(() => patch(doc, [{ key: secret, value: 'TRUE', flag: true }]), Problem);
    for (const confirmation of ['', 'REMOVE KEY', 'remove key ' + secret, 'REMOVE KEY B']) {
        assert.throws(() => plan(doc, { ...action, confirmation }), Problem);
    }
    const saved = plan(doc, { ...action, confirmation: 'REMOVE KEY ' + secret }).doc;
    assert.equal(saved.source, 'A=0\n # Keep this\nB=2');
    for (const key of ['JWT_SECRET', 'ROLL_WORKER_TOKEN', 'mongoURL', 'HKVOICE_BOT_TOKEN', 'UNKNOWN']) {
        assert.throws(() => plan(parse(key + '=existing'), { key, kind: 'remove', confirmation: 'REMOVE KEY ' + key }), Problem);
    }
});

test('input is parked, encoded safely and never becomes active until enabled', () => {
    for (const text of ['', 'A=1', secret + '=  # leave', secret + '=""\r\n']) {
        const doc = input(parse(text), secret, sample);
        assert.equal(parseEnv(doc.source)[secret], undefined);
        assert.equal(parseEnv(doc.source)[OFF + secret], sample);
        assert.equal(parseEnv(toggle(doc, discord, true).source)[secret], sample);
    }
    for (const value of ['', '\n', 'x\ny', 'has space', 'x\t', '\0', 'a'.repeat(8193)]) {
        assert.throws(() => input(parse(''), secret, value), Problem);
    }
});

test('OpenAI presence switch, worker bypass, multiple slots and independent pauses', () => {
    const source = 'OPENAI_SWITCH=FALSE\nOPENAI_SECRET_1=a\nOPENAI_SECRET_10=b\n' +
        'OPENAI_SECRET_99=c\nOPENAI_BASEPATH_11_20=end\nAI_MODEL_LOW_TOKEN_2=20\nAI_MODEL_LOW_TOKEN_2=30';
    const doc = parse(source);
    assert.ok(state(doc, openai).enabled);
    const off = toggle(doc, openai, false);
    assert.ok(!off.rows.some(r => !r.prefix && /^OPENAI_(SWITCH|SECRET_)/.test(r.name)));
    assert.equal(toggle(off, openai, true).source, source);
    const paused = plan(doc, { key: 'OPENAI_SECRET_1', kind: 'toggle' }).doc;
    assert.equal(toggle(toggle(paused, openai, false), openai, true).source, paused.source);
    assert.ok(state(parse('OPENAI_SECRET_99=fake'), openai).partial);
    assert.throws(() => toggle(parse(''), openai, true), Problem);
});

test('Voice requires separate profile, valid account, independent summary and version flags', () => {
    let doc = parse('');
    assert.throws(() => input(doc, 'HKVOICE_CF_ACCOUNT', 'bad'), Problem);
    assert.throws(() => input(doc, 'HKVOICE_CF_TOKEN', 'bad#'), Problem);
    doc = input(doc, 'HKVOICE_CF_ACCOUNT', 'a'.repeat(32));
    assert.throws(() => toggle(doc, speech, true), Problem);
    doc = input(doc, 'HKVOICE_CF_TOKEN', 'fake-token');
    assert.throws(() => toggle(doc, speech, true, { repo: true }), Problem);
    assert.throws(() => plan(doc, { kind: 'summary', key: 'HKVOICE_SUMMARY', enable: true }), Problem);
    const enabled = toggle(doc, speech, true);
    assert.equal(parseEnv(enabled.source).HKVOICE_AI, 'TRUE');
    assert.ok(!enabled.lookup('HKVOICE_SUMMARY').row);
    assert.equal(state(enabled, speech, true).enabled, false);
    assert.equal(keyStatus(enabled, 'HKVOICE_AI', true), '開關已關');
    assert.equal(parseEnv(toggle(enabled, speech, true, { legacy: true }).source).HKVOICE_AI, 'YES');
    const summary = plan(enabled, { kind: 'summary', key: 'HKVOICE_SUMMARY', enable: true }).doc;
    const stopped = toggle(summary, speech, false);
    assert.equal(parseEnv(stopped.source).HKVOICE_AI, 'FALSE');
    assert.equal(parseEnv(stopped.source)[OFF + 'HKVOICE_CF_TOKEN'], 'fake-token');
    assert.equal(toggle(stopped, speech, true).source, summary.source);
    assert.throws(() => toggle(parse('HKVOICE_AI=unexpected\n' + doc.source), speech, true), Problem);
});

test('LINE, Web and other groups check prerequisites and use correct presence semantics', () => {
    const partial = parse('LINE_CHANNEL_ACCESSTOKEN=some');
    assert.throws(() => toggle(partial, groups[4], true), Problem);
    assert.match(state(partial, groups[4]).label, /未啟用/);
    assert.throws(() => toggle(parse(''), groups[6], true), Problem);
    for (const group of groups.slice(2, -1)) {
        const doc = parse([...group.needs.map(k => k + '=abc'), 'mongoURL=demo'].join('\n'));
        const enabled = group.gate ? toggle(doc, group, true) : doc;
        assert.ok(state(enabled, group).enabled);
        assert.equal(toggle(toggle(enabled, group, false), group, true).source, enabled.source);
    }
});

test('audit, template suggestions and interface never render values or terminal controls', () => {
    const doc = parse('OPENAI_SECRET_1="' + sample + '"\nOTHER="p\nFAKE_NAME=secret"\nA=1\nA=2');
    const template = catalog('# DISCORD_CHANNEL_SECRET=' + sample + '\n# hello world');
    assert.deepEqual([...template], [secret]);
    const ui = createUI({ doc, file: '\u001B[31mfile', exists: true }, template);
    for (const key of ['a', 'escape', '1', 'down', 'return', 'escape', 'escape', '/', 'A', 'return']) {
        ui.dispatch(key, key.length === 1 ? key : '');
        for (const width of [54, 80, 115]) {
            const output = ui.render(width, 18, false);
            assert.ok(!output.includes(sample) && !output.includes('FAKE_NAME') && !output.includes('\u001B'));
            assert.ok(output.split('\n').length <= 18);
        }
    }
});

function fakeTerminal(source) {
    const session = demo();
    session.doc = parse(source);
    const saved = [];
    session.save = next => { saved.push(next.source); return next; };
    const ui = createUI(session, new Set(), { demo: true });
    const send = keyboard(ui, () => false);
    const press = (...chunks) => { for (const chunk of chunks) send(chunk); };
    return { saved, press, ui };
}
const down = '\u001B[B';
const esc = '\u001B';
const save = '\u0013';

test('arrows and keyboard can add, cancel, save, enable, disable and explicitly remove a key', () => {
    const { press, ui, saved } = fakeTerminal('');
    press(down, down, '\r', down, '\r', '\r');
    assert.equal(ui.page(), 'input');
    press(sample);
    assert.ok(!ui.render().includes(sample));
    press(esc, '\r', sample, '\r', 'Y');
    assert.equal(ui.page(), 'preview');
    assert.equal(saved.length, 0);
    press(save, esc, esc);
    assert.ok(saved[0].includes(OFF + secret));
    press('3', '\r', save, '\r', save);
    assert.equal(parseEnv(saved[1])[secret], sample);
    assert.equal(saved[2], saved[0]);
    press(down, '\r', down, '\r', 'REMOVE KEY X', '\r');
    assert.equal(saved.length, 3);
    press('\r', 'REMOVE KEY ' + secret, '\r', 'Y');
    assert.equal(saved.length, 3);
    press(save);
    assert.equal(saved[3], '');
});

test('pasted newlines, split pastes, overflow and auto-confirm sequences cannot save', () => {
    for (const parts of [['x\nY'], ['x', '\r', 'Y'], [esc + '[200~abc', '\nY', esc + '[201~'],
        [esc + '[200~' + 'x'.repeat(8300), 'Y', esc + '[201~'], ['x', esc, 'Y']]) {
        const { press, saved } = fakeTerminal('');
        press('3', down, '\r', '\r', ...parts);
        assert.equal(saved.length, 0);
    }
});

test('new file, private access, verified replacement and stale editor rejection', t => {
    const file = fixture(t);
    const first = openFile(file);
    assert.ok(!fs.existsSync(file));
    const initial = input(first.doc, secret, sample);
    first.save(initial);
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const second = openFile(file);
    const enabled = toggle(initial, discord, true);
    first.save(enabled);
    assert.throws(() => second.save(initial), Problem);
    assert.equal(fs.readFileSync(file, 'utf8'), enabled.source);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['.env']);
});

test('foreign lock, hard links, malformed UTF-8 and tracked templates are refused', t => {
    const file = fixture(t);
    const session = openFile(file);
    fs.writeFileSync(file + '.hktrpg.lock', 'other');
    assert.throws(() => session.save(parse('A=b')), Problem);
    assert.equal(fs.readFileSync(file + '.hktrpg.lock', 'utf8'), 'other');
    fs.writeFileSync(file, Buffer.from([255]));
    assert.throws(() => openFile(file), Problem);
    fs.writeFileSync(file, 'A=b');
    fs.linkSync(file, file + '.link');
    assert.throws(() => openFile(file), Problem);
    assert.throws(() => openFile(file + '.copy'), Problem);
    if (process.platform !== 'win32') {
        const alias = path.join(path.dirname(file), 'alias.env');
        fs.symlinkSync(file, alias);
        assert.throws(() => openFile(alias), Problem);
    }
});

test('failure after replacement invalidates session, retry cannot overwrite another writer', t => {
    const file = fixture(t);
    const session = openFile(file);
    const link = fs.linkSync;
    const mock = t.mock.method(fs, 'linkSync', (temp, dest) => {
        link(temp, dest);
        fs.appendFileSync(dest, '\nNEW_KEY=keep');
    });
    assert.throws(() => session.save(parse('A=1')), Problem);
    mock.mock.restore();
    assert.throws(() => session.save(parse('A=2')), Problem);
    assert.equal(fs.readFileSync(file, 'utf8'), 'A=1\nNEW_KEY=keep');
});

test('CLI audit is read-only, demo is isolated, command-line values are never echoed', t => {
    const file = fixture(t);
    const source = 'A=' + sample + '\nA=duplicate\n';
    fs.writeFileSync(file, source);
    for (const [args, status] of [[['--audit', '--file', file], 0], [['--preview'], 0], [['--file', file], 1],
        [['--demo', '--file', file], 1], [['--token', sample], 1]]) {
        const result = spawnSync(process.execPath, [__dirname, ...args], { encoding: 'utf8' });
        assert.equal(result.status, status);
        assert.ok(!(result.stdout + result.stderr).includes(sample));
    }
    assert.equal(fs.readFileSync(file, 'utf8'), source);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['.env']);
});

test('Voice private profile is opened explicitly and returning restores the exact original file', () => {
    const main = demo();
    main.repo = true;
    main.file = 'main/.env';
    const separate = demo();
    separate.file = 'home/hktrpg-voice.env';
    let opened = 0;
    const ui = createUI(main, new Set(), { openVoice: () => { opened++; return separate; } });
    ui.dispatch('text', '2');
    assert.equal(opened, 0);
    ui.dispatch('return');
    assert.equal(opened, 1);
    assert.match(ui.render(), /home\/hktrpg-voice\.env/);
    ui.dispatch('escape');
    assert.match(ui.render(), /main\/\.env/);
    assert.equal(main.doc.lookup('HKVOICE_AI').filled, false);
});

test('adding an OpenAI slot on a live profile requires explicitly enabling the new key', () => {
    const { press, saved } = fakeTerminal('OPENAI_SWITCH=TRUE\nOPENAI_SECRET_1=original');
    press('1', down, '\r', sample, '\r', save);
    assert.equal(parseEnv(saved[0]).OPENAI_SECRET_1, 'original');
    assert.equal(parseEnv(saved[0])[PAUSED + 'OPENAI_SECRET_2'], sample);
    assert.equal(parseEnv(saved[0]).OPENAI_SECRET_2, undefined);
    press('/', 'OPENAI_SECRET_2', '\r', '\r', '\r', save);
    assert.equal(parseEnv(saved[1]).OPENAI_SECRET_2, sample);
});

test('all 99 slots follow the named ten-key ranges, regardless of holes or paused keys', () => {
    const ranges = ['01_10', '11_20', '21_30', '31_40', '41_50', '51_60', '61_70', '71_80', '81_90', '91_100'];
    const env = { OPENAI_SECRET_100: 'outside', OPENAI_SECRET_0: 'outside', OPENAI_BASEPATH: 'fallback' };
    for (const group of ranges) env['OPENAI_BASEPATH_' + group] = 'https://example.invalid/' + group;
    for (let n = 1; n <= 99; n++) env['OPENAI_SECRET_' + n] = 'synthetic-' + n;
    const routes = openAiKeys(env);
    assert.equal(routes.length, 99);
    for (const { slot, baseURL, apiKey } of routes) {
        assert.equal(apiKey, 'synthetic-' + slot);
        assert.equal(baseURL, 'https://example.invalid/' + ranges[Math.ceil(slot / 10) - 1]);
    }
    for (let n = 1; n <= 99; n++) {
        if (![10, 11, 20, 21, 90, 91, 99].includes(n)) delete env['OPENAI_SECRET_' + n];
    }
    env[PAUSED + 'OPENAI_SECRET_9'] = 'paused';
    assert.deepEqual(openAiKeys(env), routes.filter(row => env['OPENAI_SECRET_' + row.slot]));
    assert.deepEqual(openAiKeys({ ...env, ROLL_WORKER_TEST_NO_OPENAI: 'true' }), []);
});

test('endpoint fallback, safe logs and read-only audit report the original slot only', () => {
    const env = { OPENAI_SECRET_10: 'private-fake-1234', OPENAI_BASEPATH_11_20: 'wrong', OPENAI_BASEPATH: 'global' };
    assert.equal(openAiKeys(env)[0].baseURL, 'global');
    delete env.OPENAI_BASEPATH;
    assert.equal(openAiKeys(env)[0].baseURL, 'https://api.openai.com/v1');
    env.OPENAI_BASEPATH_01_10 = 'https://private.invalid/hidden';
    const label = describeRoutes(openAiKeys(env));
    assert.equal(label, '#10→OPENAI_BASEPATH_01_10');
    const doc = parse(Object.entries(env).map(([k, v]) => k + '=' + v).join('\n'));
    const report = audit(doc, new Set()).join('\n');
    assert.match(report, /#10 → OPENAI_BASEPATH_01_10/);
    assert.doesNotMatch(report, /private|1234|hidden/);
});

test('bootstrap appends only missing keys, preserving every original byte and external credentials', t => {
    const file = fixture(t);
    const source = '\uFEFF# header\r\nexport SALT = "abc" # keep\r\nA=x\r\nA=y\r\n' +
        'MULTI="foo\r\nJWT_SECRET=fake\r\nbar"\r\n' + OFF + secret + '=paused\r\nOPENAI_SECRET_7=private';
    fs.writeFileSync(file, source);
    const env = { API_SECRET: 'supplied-in-memory' };
    const fail = () => assert.fail('unexpected rotation');
    const specs = { SALT: fail, API_SECRET: fail, JWT_SECRET: () => 'first', SESSION_SECRET: () => 'second' };
    assert.deepEqual(ensureDefaults(file, specs, env), ['JWT_SECRET', 'SESSION_SECRET']);
    const saved = fs.readFileSync(file, 'utf8');
    assert.equal(saved, source + '\r\nJWT_SECRET=first\r\nSESSION_SECRET=second\r\n');
    assert.deepEqual(env, { SALT: 'abc', API_SECRET: 'supplied-in-memory', JWT_SECRET: 'first', SESSION_SECRET: 'second' });
    const previous = fs.statSync(file);
    assert.deepEqual(ensureDefaults(file, specs, { API_SECRET: 'external' }), []);
    assert.equal(fs.statSync(file).ino, previous.ino);
    assert.equal(fs.readFileSync(file, 'utf8'), saved);
    assert.deepEqual(ensureDefaults(path.join(file, 'unreachable'), { SALT: fail }, { SALT: 'external' }), []);
});

test('blank, duplicate, disabled and invalid settings cannot cause partial initialization', t => {
    const file = fixture(t);
    for (const text of ['SALT=', 'SALT=""', 'SALT= # explicitly empty', 'SALT=a\nSALT=b', 'salt=x',
        OFF + 'SALT=x', PAUSED + 'SALT=y', 'A="invalid']) {
        fs.writeFileSync(file, text);
        const env = {};
        assert.throws(() => ensureDefaults(file, { JWT_SECRET: () => 'x', SALT: () => 'new' }, env), Problem);
        assert.deepEqual(env, {});
        assert.equal(fs.readFileSync(file, 'utf8'), text);
    }
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['.env']);
});

test('editor stale snapshot cannot undo worker changes, nor can startup overwrite editor changes', t => {
    const file = fixture(t);
    const old = openFile(file);
    const updated = input(old.doc, secret, sample);
    const another = openFile(file);
    old.save(updated);
    const seen = another.initialize(current => {
        assert.equal(current.source, updated.source);
        return current;
    });
    assert.equal(seen.source, updated.source);
    ensureDefaults(file, { ROLL_WORKER_TOKEN: () => 'shared' }, {});
    assert.throws(() => old.save(toggle(updated, discord, true)), Problem);
    const source = fs.readFileSync(file, 'utf8');
    assert.equal(parseEnv(source)[OFF + secret], sample);
    assert.equal(parseEnv(source).ROLL_WORKER_TOKEN, 'shared');
});

test('simultaneous gateway and worker processes agree on one persisted credential', async t => {
    const file = fixture(t);
    const script = [
        "const {ensureDefaults}=require('./utils/env/defaults');",
        "const {ensureRollWorkerToken}=require('./modules/roll-worker/ensure-token');",
        "const options={envPath:process.argv[1],logger:{info(){}}};",
        "const init=()=>ensureDefaults(options.envPath,{SALT:()=>String(process.pid)},{});",
        "if(process.argv[2]==='first')init();",
        "const token=ensureRollWorkerToken(options); init();",
        "process.stdout.write(require('node:crypto').createHash('sha256').update(token).digest('hex'));"
    ].join('\n');
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP };
    const run = order => promisify(execFile)(process.execPath, ['-e', script, file, order],
        { env, cwd: path.resolve(__dirname, '../..'), timeout: 20_000, windowsHide: true });
    const results = await Promise.allSettled(['first', 'worker', 'worker', 'first'].map(run));
    for (const item of results) if (item.status === 'rejected') throw item.reason;
    assert.equal(new Set(results.map(item => item.value.stdout)).size, 1);
    const doc = openFile(file).doc;
    assert.equal(doc.rows.length, 2);
    assert.match(doc.lookup('ROLL_WORKER_TOKEN').row.value, /^[a-f0-9]{64}$/);
    assert.equal(doc.lookup('SALT').active, true);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['.env']);
});

test('ambiguous endpoints block new activation but never prevent disabling', () => {
    const active = parse('OPENAI_SECRET_10=fake\nOPENAI_SWITCH=TRUE\nOPENAI_BASEPATH_01_10=a\nOPENAI_BASEPATH_01_10=b');
    const disabled = toggle(active, openai, false);
    assert.match(audit(disabled, new Set()).join('\n'), /端點名稱衝突/);
    assert.throws(() => toggle(disabled, openai, true), Problem);
    const paused = plan(active, { kind: 'toggle', key: 'OPENAI_SECRET_10' }).doc;
    assert.throws(() => plan(paused, { kind: 'toggle', key: 'OPENAI_SECRET_10' }), Problem);
    const external = parse(OFF + 'OPENAI_SECRET_10=fake\nopenai_basepath_01_10=a');
    assert.throws(() => toggle(external, openai, true), Problem);
    const fallback = parse(OFF + 'OPENAI_SECRET_10=fake\nOPENAI_BASEPATH=x\nOPENAI_BASEPATH=y');
    assert.throws(() => toggle(fallback, openai, true), Problem);
    const specific = parse(fallback.source + '\nOPENAI_BASEPATH_01_10=ok');
    assert.equal(toggle(specific, openai, true).lookup('OPENAI_SECRET_10').active, true);
    assert.match(audit(specific, new Set()).join('\n'), /舊版端點不同/);
});

test('startup retries a transient double link but rejects a real hard link', t => {
    const file = fixture(t);
    fs.writeFileSync(file, 'SALT=kept');
    const stat = fs.lstatSync;
    let hits = 0;
    const mock = t.mock.method(fs, 'lstatSync', (target, options) => {
        const value = stat(target, options);
        if (target === file && hits++ === 0) value.nlink = 2;
        return value;
    });
    const env = {};
    ensureDefaults(file, { SALT: () => 'unused' }, env);
    assert.equal(env.SALT, 'kept');
    assert.ok(hits >= 2);
    mock.mock.restore();
    fs.linkSync(file, file + '.linked');
    assert.throws(() => ensureDefaults(file, { JWT_SECRET: () => 'new' }, {}), Problem);
    assert.equal(fs.readFileSync(file, 'utf8'), 'SALT=kept');
});

test('Unix service can read shared configuration without being allowed to replace it', {
    skip: !process.getuid
}, t => {
    const file = fixture(t);
    fs.writeFileSync(file, 'SALT=shared');
    const uid = process.getuid();
    const mock = t.mock.method(process, 'getuid', () => uid + 1);
    const env = {};
    try {
        ensureDefaults(file, { SALT: () => 'unused' }, env);
        assert.equal(env.SALT, 'shared');
        assert.throws(() => ensureDefaults(file, { API_SECRET: () => 'unused' }, {}), Problem);
        assert.throws(() => openFile(file), Problem);
    } finally {
        mock.mock.restore();
    }
    assert.equal(fs.readFileSync(file, 'utf8'), 'SALT=shared');
});
