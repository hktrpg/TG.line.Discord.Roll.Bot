'use strict';

const { serializeExportMessage } = require('../modules/roll-worker/discord-prefetch');
const { formatTextContact } = require('../modules/roll-worker/export-history');
const translate = (key, { username, preview }) => '> ' + username + ': ' + preview + '\n';

test('preserves a discord.js reply in the text export with or without a timestamp', async () => {
    const fetch = jest.fn().mockResolvedValue({ author: { username: 'Alice' }, content: 'hello\nline two' });
    const row = await serializeExportMessage({
        type: 19, reference: { messageId: 'm' }, content: 'Hi!', channel: { messages: { fetch } }
    }, { members: [] });
    expect(fetch).toHaveBeenCalledWith('m');
    expect(formatTextContact(row, translate)).toBe('> Alice: hello\nHi!');
});

test('unavailable referenced messages preserve the reply without a dangling quote', async () => {
    const row = await serializeExportMessage({
        type: 19, reference: { messageId: 'm' }, content: 'Hi!',
        channel: { messages: { fetch: async () => { throw new Error('deleted'); } } }
    }, { members: [] });
    expect(formatTextContact(row, translate)).toBe('Hi!');
});
