'use strict';
const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const { MessageFlags } = require('discord.js');
const { Bot } = require('grammy');
const { quickStart } = require('../modules/chat/welcome');
const telegram = require('../modules/chat/telegram-welcome');
const discord = require('../modules/discord/welcome');
const i18n = require('../modules/i18n/i18n');

jest.mock('../modules/db/schema.js', () => ({}));
jest.mock('../modules/db/watchdog.js', () => ({ isDbOnline: () => false }));

afterEach(() => jest.restoreAllMocks());

describe.each(['zh-tw', 'zh-hans', 'en'])('welcome copy and payload in %s', locale => {
    test.each([true, false])('join=%s retains the original body, links and language guide', async join => {
        const data = await quickStart({ locale, join, groupid: join ? '123' : '' });
        const source = require('../lang/' + locale + '.json').welcome;
        const body = join ? source.join_message : source.first_time_message;
        expect(data.plain).toBe([...body, ...source.i18n_guide].join('\n'));
        expect(data.sections.features.lines.filter(line => line.startsWith('•'))).toHaveLength(21);
        const cards = ['home', 'features', 'links', 'language'].map(page => discord.buildCard(data, page));
        const home = cards[0].components[0].components;
        expect(home[0].content).toContain(body[0]);
        expect(home.filter(c => c.accessory).map(c => c.accessory.custom_id)).toEqual([
            'hktrpg:welcome:roll:' + locale, 'hktrpg:welcome:multi:' + locale
        ]);
        expect(home.find(c => c.type === 1).components[0].url).toBe(i18n.getBothelpUrl(locale));
        for (const card of cards) {
            expect(card.flags).toBe(MessageFlags.IsComponentsV2);
            expect(card.content).toBeUndefined();
            expect(card.embeds).toBeUndefined();
            expect(card.components[0].components.at(-1).components).toHaveLength(3);
        }
        const tg = telegram.buildCard(data, join);
        expect(tg.options.parse_mode).toBe('HTML');
        expect(tg.text.includes(data.copy.telegram_group)).toBe(join);
        expect(tg.text.length).toBeLessThanOrEqual(4096);
        expect(tg.text.match(/<blockquote expandable>/g)).toHaveLength(3);
        for (const [, body] of tg.text.matchAll(/<blockquote expandable>([\s\S]+?)<\/blockquote>/g)) {
            expect(body).not.toContain('<code>');
        }
        const buttons = tg.options.reply_markup.inline_keyboard.flat();
        expect(buttons.map(button => button.copy_text.text)).toEqual(['1D100', '.5 cc 80', 'bothelp']);
        for (const cmd of ['1D100', '.5 cc 80', 'bothelp']) expect(tg.text).toContain('<code>' + cmd + '</code>');

        // Check every original line, ignoring frame characters and platform markup.
        const strip = s => s.replaceAll(/[│╭╰├─`*\s]/gu, '');
        const original = data.plain.split('\n').map(line => strip(line).replace(/[:：]$/, '')).filter(Boolean);
        for (const payload of [JSON.stringify(cards).replaceAll(String.raw`\n`, '\n'), tg.text.replaceAll(/<\/?(?:b|code)>/g, '').replaceAll('&amp;', '&')]) {
            const actual = strip(payload);
            for (const line of original) expect(actual).toContain(line);
            expect(actual.includes('wiki.hktrpg.com')).toBe(join);
            expect(actual.includes('PORTFOLIOP')).toBe(!join);
            expect(actual.includes('docs.google.com/document')).toBe(!join);
            expect(actual).not.toMatch(/undefined|welcome\.quick_start|cc60/);
        }
    });

    test.each(['roll', 'multi', 'check'])('practice %s returns real dice privately, never modifying the shared card', async action => {
        const button = {
            customId: 'hktrpg:welcome:' + action + ':' + locale,
            guildId: 'guild', deferReply: jest.fn(), editReply: jest.fn()
        };
        expect(await discord.handleButton(button)).toBe(true);
        expect(button.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(button.editReply).toHaveBeenCalledTimes(1);
        const { content } = button.editReply.mock.calls[0][0];
        expect(content.match(/1d100/gi)).toHaveLength(action === 'multi' ? 5 : 1);
        expect(content).toContain(action === 'roll' ? '1d20+5' : 'cc 45');
        if (action === 'multi') expect(content.match(/[≦≤] 80/g)).toHaveLength(5);
        expect(content).not.toMatch(/undefined|welcome\.quick_start/);
    });
});

test.each([
    ['public', 'guild', false], ['private', 'guild', true], ['DM', null, false]
])('Discord %s navigation never edits the public welcome', async (_, guildId, ephemeral) => {
    const interaction = {
        customId: 'hktrpg:welcome:first:links:en', guildId,
        message: { flags: { has: value => value === MessageFlags.Ephemeral && ephemeral } },
        deferReply: jest.fn(), deferUpdate: jest.fn(), editReply: jest.fn()
    };
    expect(await discord.handleButton(interaction)).toBe(true);
    if (guildId && !ephemeral) {
        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.deferUpdate).not.toHaveBeenCalled();
    } else {
        expect(interaction.deferReply).not.toHaveBeenCalled();
        expect(interaction.deferUpdate).toHaveBeenCalledTimes(1);
    }
    expect(JSON.stringify(interaction.editReply.mock.calls[0][0])).toContain('PORTFOLIOP');
});

test.each(['join:admin:en', 'first:home:xx', 'first:home:en:extra'])('invalid tab %s is ignored', async id => {
    expect(await discord.handleButton({ customId: 'hktrpg:welcome:' + id })).toBe(false);
});

test('Discord does not execute custom commands embedded in practice buttons', async () => {
    const button = { customId: 'hktrpg:welcome:clear:en', deferReply: jest.fn() };
    expect(await discord.handlePractice(button)).toBe(false);
    expect(button.deferReply).not.toHaveBeenCalled();
});

test.each(['zh-tw', 'zh-hans', 'en'])('Discord retains the full %s fallback only on invalid format', async locale => {
    const send = jest.fn().mockRejectedValueOnce({ code: 50_035 }).mockResolvedValueOnce({});
    await discord.sendWelcome({ send }, { locale });
    const chunks = send.mock.calls.slice(1).map(([payload]) => payload.content);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(2000);
    const original = await quickStart({ locale });
    expect(chunks.join('\n')).toEqual(original.plain);
    const timedOut = jest.fn().mockRejectedValue({ code: 'ETIMEDOUT' });
    await expect(discord.sendWelcome({ send: timedOut }, { locale: 'en' })).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(timedOut).toHaveBeenCalledTimes(1);
});

test('DM practice works without a guild and stored credentials', async () => {
    const button = { customId: 'hktrpg:welcome:roll:en', deferReply: jest.fn(), editReply: jest.fn() };
    await discord.handlePractice(button);
    expect(button.deferReply).toHaveBeenCalledWith({});
    expect(button.editReply).toHaveBeenCalledTimes(1);
});

function telegramFixture() {
    const botInfo = { id: 101, is_bot: true, username: 'TestBot', first_name: 'Local' };
    const user = { id: 202, first_name: 'Test', is_bot: false };
    const bot = new Bot('101:local-test', { botInfo });
    const sent = [];
    bot.api.config.use(async (_call, method, payload) => {
        if (method !== 'sendMessage') throw new Error('Unexpected API method');
        sent.push(payload);
        return { ok: true, result: { message_id: sent.length } };
    });
    telegram.registerWelcomes(bot, { newUserChecker: jest.fn() });
    const run = message => bot.handleUpdate({
        update_id: 100, message: {
            message_id: 20, chat: { id: -100, type: 'supergroup' }, from: user,
            is_topic_message: true, message_thread_id: 42, ...message
        }
    });
    return { run, user, botInfo, sent };
}

test('grammY welcomes only the bot joining, including a multi-member update, in the same topic', async () => {
    const { run, user, botInfo, sent } = telegramFixture();
    await run({ new_chat_members: [user] });
    await run({ new_chat_members: [user, botInfo] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ chat_id: -100, message_thread_id: 42, parse_mode: 'HTML' });
    expect(sent[0].reply_markup.inline_keyboard[0][0].copy_text.text).toBe('1D100');
});

test('grammY /start is replayable and ignores commands addressed to a different bot', async () => {
    const { run, sent } = telegramFixture();
    for (const text of ['/start', '/start@TestBot', '/start@OtherBot']) {
        await run({ text, entities: [{ type: 'bot_command', offset: 0, length: text.length }] });
    }
    expect(sent).toHaveLength(2);
});

test('Telegram fallback keeps topic and strips HTML and unsupported keyboard', async () => {
    const sendMessage = jest.fn().mockRejectedValueOnce({ error_code: 400, description: 'BUTTON_TYPE_INVALID' })
        .mockResolvedValueOnce({});
    await telegram.sendWelcome({ chat: { id: 1, type: 'supergroup' }, message: { is_topic_message: true, message_thread_id: 4 }, api: { sendMessage } }, { locale: 'en' });
    expect(sendMessage.mock.calls[1]).toEqual([1, expect.stringContaining('.5 cc 80'), { message_thread_id: 4 }]);
    expect(sendMessage.mock.calls[1][1]).not.toContain('<code>');
});

test('message API deduplicates overlapping first use and preserves other platforms', async () => {
    const filename = require.resolve('../modules/chat/message');
    const load = compileFunction(readFileSync(filename, 'utf8'), ['require', 'module', 'process'], { filename });
    const target = { exports: {} };
    class FirstUse {
        static findOne() { return { lean: async () => null }; }
        async save() {}
    }
    const deps = {
        '../db/schema.js': { firstTimeMessage: FirstUse }, '../i18n/i18n.js': i18n,
        '../db/watchdog.js': { isDbOnline: () => true }, '../runtime/timer-manager': { setInterval() {} },
        './welcome': { quickStart }
    };
    load(name => deps[name] || require(name), target, { env: { mongoURL: 'fixture' } });
    const message = target.exports;
    const first = () => message.maybeSendFirstTimeWelcome('user1', 'Discord', { locale: 'en' });
    const results = await Promise.all([first(), first()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const original = await quickStart({ locale: 'en' });
    expect(results[0]).toBe(original.plain);
    const legacy = await message.joinMessage({ botname: 'Line', locale: 'zh-tw' });
    expect(legacy).toContain('.5 cc 80');
    expect(legacy).toContain('.lang en');
});
