'use strict';
const { quickStart, COMMANDS, renderLines } = require('./welcome');

const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const link = (label, url) => '<a href="' + escapeHtml(url).replaceAll('"', '&quot;') + '">' + escapeHtml(label) + '</a>';
const heading = title => '<b>' + escapeHtml(title) + '</b>';
const code = cmd => '<code>' + escapeHtml(cmd) + '</code>';
const fold = body => '<blockquote expandable>' + body + '</blockquote>';

function buildCard({ sections, copy }, group) {
    const { greeting, intro, commands, features, links, notes, language } = sections;
    const lines = [
        heading(greeting.join('\n')),
        '', heading(intro.title), renderLines(intro, link, escapeHtml),
        '', heading(commands.title),
        ...Object.entries(COMMANDS).map(([key, cmd], index) => {
            const label = commands.lines[index].slice(0, -cmd.length);
            return escapeHtml(label) + code(cmd) + '\n' + escapeHtml(copy[key]);
        }),
        '', escapeHtml(copy.telegram_hint)
    ];
    if (group) lines.push(escapeHtml(copy.telegram_group));
    lines.push(
        '', heading(features.title),
        fold(renderLines(features, link, line => line.startsWith('•') ? escapeHtml(line) : heading(line))),
        '', heading(links.title), renderLines(links, link, escapeHtml),
        '', heading(notes.title), fold(renderLines(notes, link, escapeHtml)),
        '', heading(language.title),
        // Keep code entities outside expandable quotes.
        fold(escapeHtml(copy.syntax) + '\n' + escapeHtml(language.lines.join('\n')))
    );
    return {
        text: lines.join('\n'),
        options: {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: copy.copy_roll, copy_text: { text: COMMANDS.roll }, style: 'primary' },
                        { text: copy.copy_multi, copy_text: { text: COMMANDS.multi } }
                    ],
                    [{ text: copy.copy_help, copy_text: { text: COMMANDS.help } }]
                ]
            }
        }
    };
}

async function sendWelcome(ctx, { join = false, locale } = {}) {
    const groupid = ctx.chat.type === 'private' ? '' : String(ctx.chat.id);
    const topic = ctx.message?.is_topic_message ? { message_thread_id: ctx.message.message_thread_id } : {};
    const data = await quickStart({ join, locale, groupid, userid: ctx.from?.id });
    if (!data.sections) return ctx.api.sendMessage(ctx.chat.id, data.plain, topic);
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
