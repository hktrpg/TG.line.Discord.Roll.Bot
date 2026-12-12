'use strict';

const { promisify } = require('node:util');
const execute = promisify(require('node:child_process').execFile);
const { getVideoExecutables } = require('./social-video-tools');
let active = 0;

async function searchVideo(query) {
    if (active >= 2) throw new Error('Busy');
    active++;
    try {
        const { stdout } = await execute(getVideoExecutables().ytDlp, [
            '--ignore-config', '--flat-playlist', '--skip-download', '--no-cache-dir',
            '--socket-timeout', '5', '--retries', '0', '--print', 'id', '--', 'ytsearch1:' + query
        ], { timeout: 12_000, windowsHide: true, maxBuffer: 32_768 });
        const id = stdout.trim();
        if (!id) return null;
        if (!/^[\w-]{11}$/.test(id)) throw new Error('Unexpected video ID');
        return 'https://www.youtube.com/watch?v=' + id;
    } finally {
        active--;
    }
}

module.exports = { searchVideo };
