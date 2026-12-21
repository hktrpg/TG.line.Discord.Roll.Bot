'use strict';
const { quickStart, COMMANDS } = require('./welcome');

const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function buildCard({ title, language, copy, guide, support }, group) {
    const lines = [
        '<b>🎲 ' + escapeHtml(title) + '</b>',
        ...Object.entries(COMMANDS).map(([key, cmd]) => '<code>' + cmd + '</code>  ' + escapeHtml(copy[key])),
        '', escapeHtml(copy.telegram_hint)
    ];
    if (group) lines.push(escapeHtml(copy.telegram_group));
    lines.push('<blockquote expandable>' + escapeHtml(language) + '\n' + escapeHtml(copy.more) + '</blockquote>');
    return {
        text: lines.join('\n'),
        options: {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: copy.copy_roll, copy_text: { text: COMMANDS.roll }, style: 'primary' },
                        { text: copy.copy_check, copy_text: { text: COMMANDS.check } }
                    ],
                    [{ text: copy.guide, url: guide }, { text: copy.support, url: support }]
                ]
            }
        }
    };
}

async function sendWelcome(ctx, { join = false, locale } = {}) {
    const groupid = ctx.chat.type === 'private' ? '' : String(ctx.chat.id);
    const topic = ctx.message?.is_topic_message ? { message_thread_id: ctx.message.message_thread_id } : {};
    const data = await quickStart({ join, locale, groupid, userid: ctx.from?.id });
    const card = buildCard(data, Boolean(groupid));
    try {
        return await ctx.api.sendMessage(ctx.chat.id, card.text, { ...topic, ...card.options });
    } catch (error) {
        if (error.error_code !== 400 || !/parse|entit|button|keyboard|reply markup/i.test(error.description || '')) throw error;
        // Older Bot API servers can reject copy buttons or expandable quotes.
        return ctx.api.sendMessage(ctx.chat.id, data.plain + (groupid ? '\n' + data.copy.telegram_group : ''), topic);
    }
}

function registerWelcomes(bot, messages) {
    bot.command('start', async ctx => {
        if (ctx.from?.is_bot) return;
        await sendWelcome(ctx);
        // Explicit /start remains replayable, but the next roll should not repeat it.
        if (ctx.from?.id && process.env.mongoURL) await messages.newUserChecker(ctx.from.id, 'Telegram');
    });
    bot.on('message:new_chat_members', async ctx => {
        if (ctx.message.new_chat_members.some(member => member.id === ctx.me.id)) {
            await sendWelcome(ctx, { join: true });
        }
    });
    bot.on(['message:group_chat_created', 'message:supergroup_chat_created'], ctx => sendWelcome(ctx, { join: true }));
}

module.exports = { buildCard, sendWelcome, registerWelcomes };
