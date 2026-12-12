'use strict';

// Optional, offline acceptance test. Only the isolated fixture receives a hook.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hktrpg-hook-'));
function run(command, args, expected = 0) {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, expected, command + ' ' + args[0] + ' returned ' + result.status);
    return result.stdout + result.stderr;
}
const git = (...args) => run('git', args);
try {
    git('init', '--quiet');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    fs.mkdirSync(path.join(cwd, 'scripts'));
    const script = 'scripts/check-staged-secrets.js';
    fs.copyFileSync(path.join(__dirname, 'check-staged-secrets.js'), path.join(cwd, script));
    run(process.execPath, [script, '--install']);
    run(process.execPath, [script, '--install'], 1);
    const file = path.join(cwd, 'fixture.txt');
    fs.writeFileSync(file, 'ordinary content\n');
    git('add', 'fixture.txt');
    git('commit', '-qm', 'ordinary');
    const sample = ['gh', 'p_', 'aB34cD56eF78'.repeat(3)].join('');
    fs.writeFileSync(file, sample + '\n');
    git('add', 'fixture.txt');
    fs.writeFileSync(file, 'ordinary content\n');
    const output = run('git', ['commit', '-qm', 'blocked'], 1);
    assert.ok(output.includes('Gitleaks blocked'));
    assert.ok(!output.includes(sample));
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), '1');
    console.log('Clean commit accepted. Staged fixture blocked without printing its content.');
} finally {
    fs.rmSync(cwd, { recursive: true, force: true });
}
