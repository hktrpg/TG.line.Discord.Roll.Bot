"use strict";

/**
 * True when exportHistoryMeta carries at least one message.
 * Empty arrays must NOT count as satisfied prefetch (would skip needsLocal).
 * @param {{ sum_messages?: unknown }|null|undefined} meta
 * @returns {boolean}
 */
function hasExportHistoryMessages(meta) {
	return Array.isArray(meta?.sum_messages) && meta.sum_messages.length > 0;
}

async function resolveExportReply(message) {
	if (message.reference?.type === 1) return null; // A forwarded message is not a reply.
	if (message.referenced_message) return message.referenced_message;
	const id = message.reference?.messageId;
	if (!id || !message.channel?.messages?.fetch) return null;
	try {
		return await message.channel.messages.fetch(id);
	} catch {
		// Deleted or inaccessible messages must not break the rest of the export.
		return null;
	}
}

function formatTextContact(message, translate) {
	const reply = message.reply_to;
	const content = message.contact || '';
	if (!reply) return content;
	return translate('export.reply_quote', {
		username: reply.userName || 'unknown',
		preview: String(reply.contact || '').split(/\r?\n/, 1)[0],
	}) + content;
}

module.exports = {
	resolveExportReply,
	formatTextContact,
	hasExportHistoryMessages,
};
