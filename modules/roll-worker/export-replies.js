'use strict';

async function localReply(element, messages, replaceMentions) {
    const ref = element.reference;
    if (ref?.channelId && ref.channelId !== element.channelId) return null;
    let original = element.referenced_message || messages.get?.(ref?.messageId);
    if (!original && ref?.messageId && element.fetchReference) {
        try {
            original = await element.fetchReference();
        } catch {
            return null;
        }
    }
    if (!original) return null;
    return { userName: original.author?.username || 'unknown', contact: await replaceMentions(original.content || '') };
}

function withReply(row, translate) {
    if (!row.reply_to) return row;
    const { userName, contact } = row.reply_to;
    const quote = translate('export.reply_quote', {
        username: userName || 'unknown',
        preview: (contact || '').split(/\r?\n/, 1)[0].slice(0, 200)
    });
    return { ...row, contact: quote + (row.contact || '') };
}

module.exports = { localReply, withReply };
