'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { Problem, parse, requireSafe } = require('../../utils/env/document');
const { openFile } = require('../../utils/env/storage');
const { audit, catalog } = require('./model');
const { createUI } = require('./ui');

const help = [
    'HKTRPG  /  ENV    私人設定管理',
    'node scripts/env-console [--file <私人檔案>] [--legacy-voice]',
    '  --demo       用合成資料練習，結束後不保留',
    '  --preview    顯示示範選單，毋須互動終端',
    '  --audit      唯讀檢查名稱及結構，不輸出值',
    '  --file       預設使用此專案根目錄的 .env',
    '  進入 Voice 頁可另開個人目錄的 hktrpg-voice.env。',
    '  --legacy-voice  舊版語音原型使用 YES 開啟，新版預設 TRUE',
    '  --help       顯示用法',
    '請先停止相關 Bot 和 Worker。只在隱藏輸入框填寫密鑰。'
].join('\n');

function demo() {
    const doc = parse('OPENAI_SWITCH=TRUE\nOPENAI_SECRET_1=example\n' +
        'HKTRPG_OFF__DISCORD_CHANNEL_SECRET=example\nTELEGRAM_CHANNEL_SECRET=example\n' +
        'LINE_CHANNEL_SECRET=example\nAI_MODEL_LOW_TOKEN_2=20\nAI_MODEL_LOW_TOKEN_2=30\n');
    return { doc, exists: true, repo: false, save: next => next };
}

const keys = new Map([
    ['\u001B[A', 'up'], ['\u001B[B', 'down'], ['\u001B[C', 'right'], ['\u001B[D', 'left'],
    ['\u001BOA', 'up'], ['\u001BOB', 'down'], ['\u001BOC', 'right'], ['\u001BOD', 'left'],
    ['\u001B[5~', 'pageup'], ['\u001B[6~', 'pagedown'], ['\u001B[H', 'home'], ['\u001B[F', 'end'],
    ['\u001B[1~', 'home'], ['\u001B[4~', 'end'], ['\r', 'return'], ['\n', 'return'],
    ['\u0013', 'save'], ['\u0008', 'backspace'], ['\u007F', 'backspace'], ['\u001B', 'escape']
]);
function keyboard(ui, exit) {
    let paste = false;
    let overflow = false;
    let data = '';
    return chunk => {
        if (chunk.includes('\u0003') || chunk === '\u0004') return exit();
        if (chunk.startsWith('\u001B[200~')) {
            paste = true;
            chunk = chunk.slice(6);
        }
        if (paste) {
            data += chunk;
            if (data.length > 8200) {
                overflow = true;
                if (!data.includes('\u001B[201~')) data = data.slice(-5);
            }
            if (!data.includes('\u001B[201~')) return true;
            paste = false;
            if (overflow) {
                data = '';
                overflow = false;
                return ui.dispatch('invalid');
            }
            const text = data.endsWith('\u001B[201~') ? data.slice(0, -6) : '\n';
            data = '';
            return ui.editing() ? ui.dispatch('text', text) : true;
        }
        if (keys.has(chunk)) return ui.dispatch(keys.get(chunk));
        if (ui.editing()) return ui.dispatch('text', chunk);
        if (chunk.length === 1) return ui.dispatch('text', ['Q', 'A'].includes(chunk) ? chunk.toLowerCase() : chunk);
        // Batch navigation is safe. A pasted sequence can never confirm a save.
        if (chunk.startsWith('\u001B') && /^(?:E\[[AB])+$/.test(chunk.replaceAll('\u001B', 'E'))) {
            for (let i = 0; i < chunk.length; i += 3) ui.dispatch(keys.get(chunk.slice(i, i + 3)));
        }
        return true;
    };
}

function interactive(ui) {
    const { stdin, stdout } = process;
    let closed = false;
    function stop() {
        if (!closed) {
            closed = true;
            stdin.pause();
            stdout.off('resize', draw);
            stdin.setRawMode(false);
            stdin.unref?.();
            stdout.write('\u001B[?2004l\u001B[?25h\u001B[?1049l');
        }
        return false;
    }
    function draw() {
        if (closed) return;
        const { columns, rows } = stdout;
        const frame = columns < 54 || rows < 16 ?
            '請將終端放大至 54 × 16 或以上。按 Ctrl+C 離開。' :
            ui.render(columns, rows, process.env.NO_COLOR === undefined);
        stdout.write('\u001B[H' + frame.replaceAll('\n', '\u001B[K\r\n') + '\u001B[J');
    }
    // On Windows another console read may already be waiting for a newline.
    // All file commits are synchronous. Exit once the terminal is restored.
    function finish() {
        stop();
        // eslint-disable-next-line n/no-process-exit -- interactive CLI only, see Windows console note above
        process.exit(process.exitCode || 0);
    }
    const input = keyboard(ui, stop);
    process.once('exit', stop);
    for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.once(signal, finish);
    process.once('uncaughtException', () => { process.exitCode = 1; finish(); });
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdout.write('\u001B[?1049h\u001B[?25l\u001B[?2004h');
    stdout.on('resize', draw);
    stdin.on('end', finish);
    stdin.on('data', chunk => {
        if (closed) return;
        if (stdout.columns < 54 || stdout.rows < 16) {
            if (chunk.includes('\u0003')) finish();
            return;
        }
        if (input(chunk)) draw();
        else finish();
    });
    draw();
}

function main() {
    let args;
    try {
        args = parseArgs({ options: { file: { type: 'string' }, 'legacy-voice': { type: 'boolean' },
            demo: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
            audit: { type: 'boolean' }, preview: { type: 'boolean' } } }).values;
    } catch {
        throw new Problem('參數無效。請用 --help 查閱用法，切勿在命令列輸入密鑰。');
    }
    if (args.help) return console.log(help);
    const example = args.demo || args.preview;
    requireSafe(!(example && (args.audit || args.file !== undefined)), '示範模式不能指定實際檔案。');
    if (!args.preview && !args.audit) requireSafe(process.stdout.isTTY && process.stdin.isTTY &&
        process.env.TERM !== 'dumb', '請在互動終端開啟，或用 --preview 查看示範。');
    const root = path.resolve(__dirname, '../..');
    const template = catalog(fs.readFileSync(path.join(root, '.env.copy'), 'utf8'));
    const session = example ? demo() : openFile(args.file === undefined ? path.join(root, '.env') : path.resolve(args.file));
    if (args.audit) {
        requireSafe(session.exists, '找不到設定檔。唯讀模式不會建立檔案。');
        return console.log(audit(session.doc, template, args['legacy-voice']).join('\n'));
    }
    const openVoice = () => openFile(path.join(os.homedir(), 'hktrpg-voice.env'));
    const ui = createUI(session, template, { demo: example, legacy: args['legacy-voice'], openVoice });
    if (args.preview) return console.log(ui.render(78, 25, false));
    interactive(ui);
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error instanceof Problem ? error.message : '無法開啟設定。請檢查檔案格式、路徑及權限。');
        process.exitCode = 1;
    }
}

module.exports = { demo, keyboard };
