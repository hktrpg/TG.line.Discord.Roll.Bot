'use strict';

const MESSAGE_SPLITOR = (/\S+/ig);
const channelKeyword = '';

function jsonEscape(str) {
    if (typeof str !== 'string') return '';
    return str
        .replaceAll('\\', String.raw`\\`)
        .replaceAll('"', String.raw`\"`)
        .replaceAll('\n', String.raw`\n`)
        .replaceAll('\r', String.raw`\r`)
        .replaceAll('\t', String.raw`\t`);
}

module.exports = { MESSAGE_SPLITOR, channelKeyword, jsonEscape };
