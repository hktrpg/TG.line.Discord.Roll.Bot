'use strict';

const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const version = '8.30.1';
const check = spawnSync('gitleaks', ['version'], { encoding: 'utf8' });
if (check.status !== 0 || check.stdout.trim().replace(/^v/, '') !== version) {
    console.error('Gitleaks ' + version + ' is required on PATH. See docs/issue-verification.md.');
    process.exitCode = 2;
} else if (process.argv[2] === '--install') {
    const custom = spawnSync('git', ['config', '--get', 'core.hooksPath']);
    if (custom.status !== 1) throw new Error('Existing hooksPath or Git configuration error. Use the manual check.');
    const hooks = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { encoding: 'utf8' }).trim();
    fs.mkdirSync(hooks, { recursive: true });
    // Exclusive creation protects hooks already installed by another tool.
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexec node scripts/check-staged-secrets.js\n',
        { flag: 'wx', mode: 0o755 });
    console.log('Installed pre-commit hook. Keep this script available in every checkout sharing the hook.');
} else {
    // Do not forward raw scanner stderr, diff data, findings or snippets to Git clients.
    const result = spawnSync('gitleaks', ['git', '--staged', '--redact=100', '--no-banner', '--exit-code=42'],
        { stdio: 'ignore' });
    if (result.status === 42) {
        console.error('Gitleaks blocked staged changes. Review the staged files locally.');
        process.exitCode = 1;
    } else if (result.status !== 0) {
        console.error('Gitleaks scan failed. Check the Git repository and scanner installation.');
        process.exitCode = 2;
    } else {
        console.log('Gitleaks staged scan passed.');
    }
}
