'use strict';

const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const grammy = require('grammy');
const telegramVideo = require('../modules/chat/telegram-social-video');

const url = 'https://www.facebook.com/reel/123';
const video = [{
    file: 'fake.mp4', name: 'social-video.mp4', contentType: 'video/mp4', dimensions: { width: 720, height: 1280 },
}];
const botInfo = { id: 100, is_bot: true, first_name: 'Local Test', username: 'LocalTestBot' };
const user = { id: 101, is_bot: false, first_name: 'Test Sender', username: 'TestSender' };
const chat = { id: -100_123, type: 'supergroup', title: 'Local Fixture' };

async function runTelegramCommand(deliver, failUpload = false, text = '.video ' + url, replyTo, deferredTest) {
    const calls = [];
    const delivery = [];
    let handleUpdate;
    let deliverQueued;
    const parsed = Promise.withResolvers();
    class LocalBot extends grammy.Bot {
        constructor() {
            super('100:synthetic-test-token', { botInfo });
            this.api.config.use(async (_call, method, payload) => {
                if (method === 'getMe') return { ok: true, result: botInfo };
                if (method === 'getChatMember') return { ok: true, result: { status: 'member', user } };
                if (method === 'getChatMemberCount') return { ok: true, result: 2 };
                calls.push({ method, payload });
                if (deferredTest && method === 'sendMessage') await deferredTest.onSend(payload.text);
                if (failUpload && method === 'sendVideo') {
                    return { ok: false, error_code: 403, description: 'Forbidden' };
                }
                return { ok: true, result: method === 'deleteMessage' ? true : { message_id: 501 } };
            });
            handleUpdate = update => this.handleUpdate(update);
        }

        start() {
            return Promise.resolve();
        }
    }

    const dependencies = {
        grammy: { ...grammy, Bot: LocalBot },
        ws: {},
        '../modules/misc/candleDays.js': {},
        '../modules/runtime/schedule': {},
        './runtime/problem-debug': {},
        './chat/getRoll': {},
        './analytics': { findRollList: async () => Boolean(deferredTest?.command) },
        './roll-worker/parse-router': {
            shouldSkipLocalFindRollList: () => false,
            parseInput: async (params, { replyTarget }) => { parsed.resolve({ params, replyTarget }); return { deferred: true }; },
        },
        './roll-worker/defer-queue': { registerDeliverer: (_platform, fn) => { deliverQueued = fn; } },
        './roll-worker/dark-rolling': { getCurrentGroupGms: async () => deferredTest.gms },
        './chat/social-video': { handleSocialVideo(input) {
            if (!deliver) return Promise.resolve(false);
            const task = Promise.resolve().then(() => deliver(input));
            delivery.push(task);
            return task;
        } },
        './chat/telegram-social-video': telegramVideo,
        './chat/message': {},
        './i18n/i18n.js': { resolveLocale: async () => 'zh-tw', createTranslator: () => key => key },
        './chat/level': {},
        './chat/logs': {},
    };
    const filename = require.resolve('../modules/core-Telegram');
    const load = compileFunction(readFileSync(filename, 'utf8'), ['require', 'exports', 'process'], { filename });
    load(name => {
        if (!Object.hasOwn(dependencies, name)) throw new Error('Unexpected gateway dependency: ' + name);
        return dependencies[name];
    }, {}, { env: { TELEGRAM_CHANNEL_SECRET: '100:synthetic-test-token' } });
    if (deferredTest && !deferredTest.command) return deferredTest.run(deliverQueued, calls);
    await handleUpdate({
        update_id: 200,
        message: { message_id: 500, chat, from: user, text, is_topic_message: true, message_thread_id: 10, reply_to_message: replyTo },
    });
    if (deferredTest) return deferredTest.run(deliverQueued, calls, await parsed.promise);
    expect(delivery).toHaveLength(1);
    const [result] = await Promise.allSettled(delivery);
    return { calls, result };
}

test.each([2, 5])('Telegram awaits all %i chunks and resumes after the last acknowledged chunk', async count => {
    const chunks = Array.from({ length: count }, (_, i) => String.fromCodePoint(65 + i).repeat(2000));
    const first = Promise.withResolvers();
    let fail = true;
    await runTelegramCommand(null, false, '', null, {
        async onSend(text) {
            if (text === chunks[0]) await first.promise;
            if (text === chunks[1] && fail) { fail = false; throw new Error('send failed'); }
        },
        async run(deliver, calls) {
            const job = { replyTarget: { chatId: chat.id } };
            const result = { text: chunks.join('') };
            const sending = deliver(job, result);
            await new Promise(resolve => setImmediate(resolve));
            expect(calls.map(c => c.payload.text)).toEqual(chunks.slice(0, 1));
            first.resolve();
            await expect(sending).rejects.toThrow('send failed');
            await deliver(job, result);
            expect(calls.map(c => c.payload.text)).toEqual([chunks[0], chunks[1], ...chunks.slice(1)]);
        },
    });
});

test('deferred roll, level-up and drop notice go to the original Telegram topic', async () => {
    await runTelegramCommand(null, false, '1d6', null, {
        command: true,
        onSend() {},
        async run(deliver, calls, job) {
            await deliver(job, { LevelUp: 'new level', text: 'X'.repeat(2001) });
            await deliver(job, { _deferDropped: 'expire', text: 'expired' });
            expect(calls.map(c => c.payload.message_thread_id)).toEqual([10, 10, 10, 10]);
            expect(calls.slice(1).every(c => c.payload.reply_parameters?.message_id === 500)).toBe(true);
        },
    });
});

test.each([[1, ['101']], [2, ['101', '202']], [3, ['202']]])('queued private mode %i keeps the result in authorised DMs', async (privatemsg, expected) => {
    await runTelegramCommand(null, false, ['dr', 'ddr', 'dddr'][privatemsg - 1] + ' 1d6', null, {
        command: true,
        gms: [{ userid: '202' }, { userid: 202 }, { userid: chat.id }],
        onSend() {},
        async run(deliver, calls, job) {
            expect(job.replyTarget.privatemsg).toBe(privatemsg);
            expect(job.params.inputStr).toBe('1d6');
            this.gms.push({ userid: 303 });
            await deliver(job, { text: 'secret result' });
            await deliver(job, { text: 'secret result' });
            const secret = calls.filter(c => c.payload.text.includes('secret result'));
            expect(secret.map(c => String(c.payload.chat_id)).sort()).toEqual(expected);
            expect(secret.every(c => c.payload.message_thread_id === undefined)).toBe(true);
            expect(calls.filter(c => c.payload.chat_id === chat.id)).toHaveLength(1);
        },
    });
});

test('Telegram attaches a mention and original link to the video in the same topic', async () => {
    const { calls, result } = await runTelegramCommand(input => input.sendMedia({ attachments: video, url }));

    expect(result.status).toBe('fulfilled');
    expect(calls.map(call => call.method)).toEqual(['sendVideo']);
    expect(calls[0].payload).toMatchObject({
        caption: '@TestSender : 已下載 ' + url,
        caption_entities: [{ type: 'text_mention', offset: 0, length: '@TestSender'.length, user }],
        message_thread_id: 10,
        width: 720,
        height: 1280,
        supports_streaming: true,
    });
    expect(calls[0].payload.reply_parameters).toBeUndefined();
});

test('Telegram reads the replied post but its delete callback targets the command', async () => {
    const original = { message_id: 499, chat, from: user, text: url };
    const { calls, result } = await runTelegramCommand(async input => {
        expect(await input.getRepliedMessage()).toMatchObject({ text: url });
        await input.deleteCommand();
    }, false, '.video', original);

    expect(result.status).toBe('fulfilled');
    expect(calls.map(call => call.method)).toEqual(['deleteMessage']);
    expect(calls[0].payload).toMatchObject({ chat_id: chat.id, message_id: 500 });
});

test('a bare /video can reply with a selective input prompt in the same topic', async () => {
    const { calls, result } = await runTelegramCommand(input => input.promptForLink(), false, '/video');
    expect(result.status).toBe('fulfilled');
    expect(calls.map(call => call.method)).toEqual(['sendMessage']);
    expect(calls[0].payload).toMatchObject({
        text: telegramVideo.videoLinkPrompt,
        message_thread_id: 10,
        reply_parameters: { message_id: 500 },
        reply_markup: { force_reply: true, selective: true },
        entities: [{ ...telegramVideo.videoLinkPromptMention, user }],
    });
});

test('only the intended user can use a /video link prompt as an explicit request', async () => {
    const prompt = {
        message_id: 499, chat, from: botInfo, text: telegramVideo.videoLinkPrompt,
        entities: [{ ...telegramVideo.videoLinkPromptMention, user }],
    };
    const { calls, result } = await runTelegramCommand(async input => {
        expect(input.linkPromptReply).toBe(true);
        await input.sendMedia({ attachments: video, url });
    }, false, url, prompt);

    expect(result.status).toBe('fulfilled');
    expect(calls.map(call => call.method)).toEqual(['sendVideo']);
    expect(calls[0].payload.caption).toBe('@TestSender : 已下載 ' + url);
    expect(telegramVideo.isTelegramVideoLinkReply({ reply_to_message: prompt, from: { id: 102 } }, botInfo.id)).toBe(false);
    expect(telegramVideo.isTelegramVideoLinkReply({ reply_to_message: prompt, from: user }, 103)).toBe(false);
});

test('Telegram propagates an attachment upload failure to the shared handler', async () => {
    const { calls, result } = await runTelegramCommand(input => input.sendMedia({ attachments: video, url }), true);

    expect(result.status).toBe('rejected');
    expect(calls.map(call => call.method)).toEqual(['sendVideo']);
});

test('Telegram sends the photo and video in one album with one caption', async () => {
    const attachments = [{ file: 'fake.jpg' }, ...video];
    const { calls, result } = await runTelegramCommand(input => input.sendMedia({ attachments, url }));

    expect(result.status).toBe('fulfilled');
    expect(calls.map(call => call.method)).toEqual(['sendMediaGroup']);
    expect(calls[0].payload.media[0].caption).toBe('@TestSender : 已下載 ' + url);
    expect(calls[0].payload.media[0].type).toBe('photo');
    expect(calls[0].payload.media[1]).toMatchObject({ type: 'video', width: 720, height: 1280, supports_streaming: true });
    expect(calls[0].payload.media[1].caption).toBeUndefined();
    expect(calls[0].payload.message_thread_id).toBe(10);
});

test('Telegram keeps a ten-photo batch and the single remaining photo in the same topic, mentioning the sender once', async () => {
    const link = 'https://www.instagram.com/p/example/';
    const attachments = Array.from({ length: 11 }, (_, i) => ({ file: i + '.jpg', contentType: 'image/jpeg' }));
    const signal = AbortSignal.timeout(5000);
    const { calls, result } = await runTelegramCommand(async input => {
        await input.sendMedia({
            attachments: attachments.slice(0, 10), url: link, batch: { start: 1, end: 10, total: 11, photos: true }, signal,
        });
        await input.sendMedia({
            attachments: attachments.slice(10), url: link, batch: { start: 11, end: 11, total: 11, photos: true }, signal,
        });
    });
    expect(result.status).toBe('fulfilled');
    expect(calls.map(call => call.method)).toEqual(['sendMediaGroup', 'sendPhoto']);
    expect(calls.map(call => call.payload.message_thread_id)).toEqual([10, 10]);
    const { media } = calls[0].payload;
    expect(media).toHaveLength(10);
    expect(media[0].caption).toBe('@TestSender 已下載第 1 至 10 張相片（共 11 張）\n' + link);
    expect(media[0].caption_entities[0].type).toBe('text_mention');
    expect(media[1].caption).toBeUndefined();
    expect(calls[1].payload.caption).toBe('已下載第 11 張相片（共 11 張）\n' + link);
    expect(calls[1].payload.caption_entities).toEqual([]);
});
