'use strict';

const fs = require('node:fs');
const path = require('node:path');

function moduleNames(directory) {
    return fs.readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
        .map(entry => entry.name).sort();
}

function loadFeatures(enableDirectory = path.join(__dirname, 'enable')) {
    const available = path.join(__dirname, 'available');
    const files = moduleNames(available);
    const enabled = new Set(moduleNames(enableDirectory));
    for (const file of enabled) {
        if (!files.includes(file)) throw new Error('Unknown WWW enable file: ' + file);
    }
    return files.map(file => ({
        ...require(path.join(available, file)),
        name: path.basename(file, '.js'),
        enabled: enabled.has(file)
    }));
}

module.exports = { loadFeatures };
