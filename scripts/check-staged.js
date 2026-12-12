'use strict';
const { spawnSync } = require('node:child_process');

function checkStaged(binary = process.env.GITLEAKS_BIN || 'gitleaks', cwd = process.cwd()) {
    const options = { cwd, windowsHide: true, timeout: 60_000, encoding: 'utf8' };
    const version = spawnSync(binary, ['version'], options);
    if (version.status !== 0 || !/^v?8\.30\.1$/.test(version.stdout.trim())) {
        throw new Error('Gitleaks 8.30.1 is required. See docs/GITLEAKS.md.');
    }
    // Never forward scanner diagnostics, even on a scanner error.
    const result = spawnSync(binary, ['git', '--pre-commit', '--staged', '--redact=100',
        '--no-banner', '--exit-code=23', '.'], { ...options, stdio: 'ignore' });
    if (result.status === 23) throw new Error('Potential secret in staged changes. Review the index before committing.');
    if (result.status !== 0) throw new Error('Gitleaks could not complete the staged scan.');
}

if (require.main === module) {
    try {
        checkStaged();
        console.log('Staged scan passed.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
module.exports = { checkStaged };
