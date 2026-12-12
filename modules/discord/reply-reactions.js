'use strict';

let index;

function keywordIndex() {
    if (index) return index;
    const names = new Map();
    const entries = Object.entries(require('emojilib'));
    // Prefer canonical names over a synonym of an unrelated emoji.
    for (const [emoji, [name]] of entries) {
        names.set(emoji, emoji);
        names.set(name, emoji);
    }
    for (const [emoji, keywords] of entries) {
        for (const keyword of keywords) {
            if (!names.has(keyword)) names.set(keyword, emoji);
        }
    }
    for (let i = 0; i <= 9; i++) names.set(String(i), i + '\uFE0F\u20E3');
    for (let i = 0; i < 26; i++) {
        const symbol = String.fromCodePoint(0x1_F1_E6 + i);
        names.set(String.fromCodePoint(97 + i), symbol);
        names.set(symbol, symbol);
    }
    names.set('heart', '❤️');
    names.set('❤', '❤️');
    names.set('cloud', '☁️');
    names.set('☁', '☁️');
    index = names;
    return index;
}

function resolveReactions(words) {
    if (!Array.isArray(words) || words.length === 0 || words.length > 10) return null;
    const names = keywordIndex();
    const items = new Set();
    for (const word of words) {
        if (typeof word !== 'string' || word.length > 80) return null;
        const emoji = names.get(word.toLowerCase().replace(/^:([^:]+):$/, '$1'));
        if (!emoji) return null;
        items.add(emoji);
    }
    return [...items];
}

// Only the gateway holds a live message. Never accept a channel or message ID from a worker.
async function reactToReply(message, items, t) {
    const reference = message.reference;
    if (message.isInteraction || !reference?.messageId || !message.channelId ||
        reference.channelId !== message.channelId || (reference.guildId && reference.guildId !== message.guildId) ||
        typeof message.fetchReference !== 'function') return t('emoji.reply');
    const reactions = resolveReactions(items);
    if (!reactions) return t('emoji.invalid');
    let target;
    try {
        target = await message.fetchReference();
    } catch {
        return t('emoji.missing');
    }
    if (!target || target.id !== reference.messageId || target.channelId !== message.channelId ||
        target.guildId !== message.guildId) return t('emoji.missing');
    let added = 0;
    for (const symbol of reactions) {
        try {
            await target.react(symbol);
            added++;
        } catch {
            return t('emoji.failed', { added, total: reactions.length });
        }
    }
    return '';
}

module.exports = { resolveReactions, reactToReply };
