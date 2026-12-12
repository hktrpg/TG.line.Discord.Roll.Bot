'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const script = require.resolve('../scripts/check-staged');

test('fails closed when the scanner is missing', () => {
    const { checkStaged } = require('../scripts/check-staged');
    expect(() => checkStaged('hktrpg-missing-gitleaks-test')).toThrow('8.30.1');
});

const integration = process.env.GITLEAKS_BIN ? test : test.skip;
integration('real staged scan blocks only staged secrets and does not print their values', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hktrpg-scan-'));
    const env = { ...process.env };
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
    const options = { cwd, env, windowsHide: true, encoding: 'utf8' };
    const git = (...args) => execFileSync('git', args, options);
    const scan = () => spawnSync(process.execPath, [script], options);
    const file = path.join(cwd, 'sample.txt');
    try {
        git('init', '--quiet');
        fs.writeFileSync(file, 'hello world\n');
        git('add', 'sample.txt');
        const sample = 'gh' + 'p_' + 'AbcD1234x'.repeat(4);
        fs.writeFileSync(file, 'token=' + sample + '\n');
        expect(scan().status).toBe(0);
        git('add', 'sample.txt');
        fs.writeFileSync(file, 'hello world\n');
        const blocked = scan();
        expect(blocked.status).toBe(1);
        expect(blocked.stderr).toContain('Potential secret');
        expect(blocked.stderr + blocked.stdout).not.toContain(sample);
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
    }
}, 30_000);
