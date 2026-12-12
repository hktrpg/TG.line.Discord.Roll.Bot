'use strict';

const { resolveReactions, reactToReply } = require('../modules/discord/reply-reactions');
const cmd = require('../roll/add-emoji');
const t = (key, options) => options ? key + ' ' + options.added + '/' + options.total : key;
const run = (words, botname = 'Discord') => cmd.rollDiceCommand({ mainMsg: ['.emoji', ...words], botname, t });

function fixture() {
    const target = { id: 'reply', channelId: 'room', guildId: 'group', react: jest.fn() };
    const message = {
        channelId: 'room', guildId: 'group', reference: { messageId: 'reply', channelId: 'room', guildId: 'group' },
        fetchReference: jest.fn().mockResolvedValue(target)
    };
    return { target, message };
}

test('original ten keywords survive worker JSON and react in order without a chat reply', async () => {
    const { message, target } = fixture();
    const result = await run('1 2 3 4 5 a b c HEART cloud'.split(' '));
    const wire = JSON.stringify(result);
    const { replyReactions } = JSON.parse(wire);
    expect(await reactToReply(message, replyReactions, t)).toBe('');
    expect(target.react.mock.calls.flat()).toEqual(['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '🇦', '🇧', '🇨', '❤️', '☁️']);
    expect(message.fetchReference).toHaveBeenCalledTimes(1);
});

test('deduplicates keywords, Unicode and colon names, preferring canonical names', () => {
    expect(resolveReactions([':fire:', '🔥', 'thumbsup', '👍', 'cloud', '☁'])).toEqual(['🔥', '👍', '☁️']);
});

test('rejects unknown names and excessive input before any reaction', async () => {
    const { message } = fixture();
    for (const input of [['heart', 'not-an-emoji-keyword'], Array.from({ length: 11 }, () => 'a'), ['<:bad:123>']]) {
        expect(await run(input)).toMatchObject({ text: 'emoji.invalid' });
        expect(await reactToReply(message, input, t)).toBe('emoji.invalid');
    }
    expect(message.fetchReference).not.toHaveBeenCalled();
    expect(await run(['1'], 'Line')).toMatchObject({ text: 'emoji.discord_only' });
    expect(await run(['help'])).toMatchObject({ text: 'emoji.help' });
});

test.each([{}, { messageId: 'reply', channelId: 'other' }, { messageId: 'reply', channelId: 'room', guildId: 'other' }])('no target or cross-room reference %p', async ref => {
    const { message } = fixture();
    message.reference = ref;
    expect(await reactToReply(message, ['🔥'], t)).toBe('emoji.reply');
    expect(message.fetchReference).not.toHaveBeenCalled();
});

test('deleted or mismatched messages never receive reactions', async () => {
    const { message, target } = fixture();
    message.fetchReference.mockRejectedValueOnce(new Error('missing'));
    expect(await reactToReply(message, ['🔥'], t)).toBe('emoji.missing');
    target.id = 'other';
    expect(await reactToReply(message, ['🔥'], t)).toBe('emoji.missing');
    expect(target.react).not.toHaveBeenCalled();
});

test('does not repeat completed reactions or continue after a failed request', async () => {
    const { message, target } = fixture();
    target.react.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('permission'));
    expect(await reactToReply(message, ['🔥', '❤️', '👍'], t)).toBe('emoji.failed 1/3');
    expect(target.react).toHaveBeenCalledTimes(2);
});
