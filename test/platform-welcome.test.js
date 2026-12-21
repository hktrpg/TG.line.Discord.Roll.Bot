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
    test.each([true, false])('join=%s puts working dice first and localizes the guide', async join => {
        const data = await quickStart({ locale, join, groupid: join ? '123' : '' });
        expect(data.title).toBe(join ? data.copy.join : data.copy.first);
        expect(data.language).toBe(join ? data.copy.lang_group : data.copy.lang_dm);
        expect(data.plain.split('\n')[1]).toContain('1D100');
        expect(data.plain.split('\n')[2]).toContain('cc 60');
        expect(data.plain.length).toBeLessThan(900);
        expect(data.plain).not.toMatch(/undefined|welcome\.quick_start|\.cc |2025/);

        const message = discord.buildCard(data);
        expect(message.flags).toBe(MessageFlags.IsComponentsV2);
        expect(message.content).toBeUndefined();
        expect(message.embeds).toBeUndefined();
        const components = message.components[0].components;
        expect(components[0].content).toContain(data.title);
        expect(components[1].accessory.custom_id).toBe('hktrpg:welcome:roll:' + locale);
        expect(components[2].accessory.custom_id).toBe('hktrpg:welcome:check:' + locale);
        expect(components[3].content).toContain('/hk');
        expect(components.find(c => c.type === 1).components[0].url).toBe(i18n.getBothelpUrl(locale));

        const tg = telegram.buildCard(data, join);
        expect(tg.text).toContain('<code>1D100</code>');
        expect(tg.text).toContain('<code>cc 60</code>');
        expect(tg.text.includes(data.copy.telegram_group)).toBe(join);
        expect(tg.options.parse_mode).toBe('HTML');
        const [copies, links] = tg.options.reply_markup.inline_keyboard;
        expect(copies.map(button => button.copy_text.text)).toEqual(['1D100', 'cc 60']);
        expect(links[0].url).toBe(i18n.getBothelpUrl(locale));
    });

    test.each(['roll', 'check'])('practice %s returns real dice privately, never modifying the shared card', async action => {
        const button = {
            customId: 'hktrpg:welcome:' + action + ':' + locale,
            guildId: 'guild', deferReply: jest.fn(), editReply: jest.fn()
        };
        expect(await discord.handlePractice(button)).toBe(true);
        expect(button.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(button.editReply).toHaveBeenCalledTimes(1);
        const { content } = button.editReply.mock.calls[0][0];
        expect(content).toMatch(/1d100/i);
        expect(content).toContain(action === 'check' ? 'cc 45' : '1d20+5');
        expect(content).not.toMatch(/undefined|welcome\.quick_start/);
    });
});

test('Discord does not execute custom commands embedded in practice buttons', async () => {
    const button = { customId: 'hktrpg:welcome:clear:en', deferReply: jest.fn() };
    expect(await discord.handlePractice(button)).toBe(false);
    expect(button.deferReply).not.toHaveBeenCalled();
});

test('Discord falls back to short plain text only for an invalid payload', async () => {
    const send = jest.fn().mockRejectedValueOnce({ code: 50_035 }).mockResolvedValueOnce({});
    await discord.sendWelcome({ send }, { locale: 'en' });
    expect(send.mock.calls[1][0].content).toContain('1D100');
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
    expect(sendMessage.mock.calls[1]).toEqual([1, expect.stringContaining('cc 60'), { message_thread_id: 4 }]);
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
    expect(results[0].split('\n')[1]).toContain('1D100');
    const legacy = await message.joinMessage({ botname: 'Line', locale: 'zh-tw' });
    expect(legacy).toContain('.5 cc 80');
    expect(legacy).toContain('.lang en');
});
