const { localReply, withReply } = require('../modules/roll-worker/export-replies');
const quote = (_, { username, preview }) => '> ' + username + ': ' + preview + '\n';
test('cached original and worker reply use the same short preview', async () => {
    const original = { author: { username: 'KP' }, content: 'hello\r\nnext' };
    const reply = await localReply({ reference: { messageId: '1' } }, new Map([['1', original]]), s => s);
    const row = { reply_to: reply, contact: 'answer' };
    expect(withReply(row, quote).contact).toBe('> KP: hello\nanswer');
    expect(row.contact).toBe('answer');
});
test('deleted originals and cross-channel references are skipped', async () => {
    const fetchReference = jest.fn().mockRejectedValue(new Error('gone'));
    const element = { channelId: '1', reference: { messageId: 'a', channelId: '2' }, fetchReference };
    expect(await localReply(element, {})).toBeNull();
    expect(fetchReference).not.toHaveBeenCalled();
    element.reference.channelId = '1';
    expect(await localReply(element, {})).toBeNull();
    expect(fetchReference).toHaveBeenCalledTimes(1);
});
