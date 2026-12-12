const { playIdentity } = require('../modules/discord/private-identities');
const { rollDiceCommand } = require('../roll/identity');

test.each(['wolf', 'undercover'])('private opt-in distribution for %s', async mode => {
    const users = ['A', 'B', 'C', 'D'].map(id => ({ id, send: jest.fn() }));
    const run = async (index, action, channelId = mode) => {
        const data = await rollDiceCommand({ mainMsg: ['.identity', action, mode], botname: 'Discord', groupid: 'guild', channelid: channelId });
        return playIdentity({ guildId: 'guild', channelId, author: users[index] }, data.identityAction, false);
    };
    await run(0, 'open');
    await run(0, 'join');
    await run(0, 'join');
    await run(1, 'join');
    expect(await run(0, 'start')).toContain('3 人');
    await run(2, 'join');
    expect(await run(1, 'start')).toContain('主持人');
    expect(await run(0, 'start')).toContain('已完成');
    expect(await run(0, 'start')).toContain('一次');
    await run(3, 'me');
    expect(users[3].send).not.toHaveBeenCalled();
    await run(0, 'me', 'other-room');
    expect(users[0].send).not.toHaveBeenCalled();
    users[0].send.mockRejectedValueOnce(new Error('closed'));
    expect(await run(0, 'me')).toContain('未能私訊');
    expect(await run(0, 'me')).toBe('已私訊你的牌。');
    expect(users[0].send.mock.calls[0]).toEqual(users[0].send.mock.calls[1]);
    await run(1, 'me');
    await run(2, 'me');
    if (mode === 'undercover') {
        expect(new Set(users.slice(0, 3).map(u => u.send.mock.calls[0][0].content)).size).toBe(2);
    }
    expect(await run(1, 'close')).toContain('只限');
    await run(0, 'close');
    expect(await run(0, 'me')).toContain('未開局');
});
