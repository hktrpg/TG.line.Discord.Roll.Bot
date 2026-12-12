'use strict';

function exclusions(input) {
    const tail = /(?:^|\s)--exclude(?:\s+([\s\S]*))?$/i.exec(input);
    if (!tail) return [];
    const words = (tail[1] || '').split('|').map(word => word.trim().toLowerCase());
    if (words.length > 10 || words.some(word => !word || word.length > 80)) return null;
    return words;
}

function filterHistory(history, words) {
    if (words.length === 0 || !history?.sum_messages) return history;
    function matches(row) {
        const content = [row.contact, ...(row.embeds || []).map(item =>
            typeof item === 'string' ? item : JSON.stringify(item))].join('\n').toLowerCase();
        return words.some(word => content.includes(word));
    }
    const rows = history.sum_messages.filter(row => !matches(row)).map(row =>
        row.reply_to && matches(row.reply_to) ? { ...row, reply_to: null } : row);
    return { ...history, sum_messages: rows, totalSize: rows.length };
}

module.exports = { exclusions, filterHistory };
