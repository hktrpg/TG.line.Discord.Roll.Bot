'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { formatPairingCode } = require('./whatsapp-link-mode');

const TTL_MS = 180_000;

// Container-local tmpfs. Never put a pairing code in the persistent LocalAuth volume.
function createPairingDisplay(dir = '/dev/shm') {
    const file = path.join(dir, 'hktrpg-whatsapp-pairing');
    let timer;
    function clear() {
        clearTimeout(timer);
        try {
            fs.unlinkSync(file);
        } catch (error) {
            if (error.code !== 'ENOENT') console.warn('[Whatsapp] Cannot clear pairing display');
        }
    }
    function update(code) {
        clear();
        const value = formatPairingCode(code);
        if (!value) return false;
        const temp = file + '.' + randomUUID();
        try {
            fs.writeFileSync(temp, value, { flag: 'wx', mode: 0o600 });
            fs.renameSync(temp, file);
        } catch {
            try { fs.unlinkSync(temp); } catch { /* no temporary file */ }
            return false;
        }
        timer = setTimeout(clear, TTL_MS);
        timer.unref?.();
        return true;
    }
    return { update, clear };
}

module.exports = { createPairingDisplay };
