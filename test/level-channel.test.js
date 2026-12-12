const { deliverLevelUp } = require('../modules/discord/level-channel');
const model = { findOne: jest.fn(), updateOne: jest.fn() };
function dependencies(id) {
    if (id.includes('/schema')) return { trpgLevelSystem: model };
    if (id.includes('watchdog') || id.includes('chat/level')) return { invalidateGroupConfig: jest.fn() };
    return require(id);
}
// Load the actual CommonJS wrapper, including its top-level environment guard.
const filename = require.resolve('../roll/z_Level_system');
const loaded = { exports: {} };
require('node:vm').compileFunction(require('node:fs').readFileSync(filename, 'utf8'),
    ['module', 'require', 'process'], { filename })(loaded, dependencies, { env: { mongoURL: 'test' } });
const { rollDiceCommand } = loaded.exports;
test('only a guild admin can set the current channel, never a supplied target', async () => {
    const ctx = { mainMsg: ['.level', 'channel', 'here', 'foreign'], channelid: 'local', groupid: 'g', botname: 'Discord' };
    await rollDiceCommand({ ...ctx, userrole: 2 });
    expect(model.updateOne).not.toHaveBeenCalled();
    await rollDiceCommand({ ...ctx, userrole: 3 });
    expect(model.updateOne).toHaveBeenCalledWith({ groupid: 'g' }, { $set: { levelChannelId: 'local' } }, { upsert: true });
});
test('default routing, configured delivery and cross-guild rejection', async () => {
    const send = jest.fn();
    const channel = { guildId: 'g', isTextBased: () => true, send };
    const guild = { id: 'g', channels: { fetch: jest.fn().mockResolvedValue(channel) } };
    const ctx = { guild, groupid: 'g', content: 'level', model };
    model.findOne.mockReturnValueOnce({ lean: async () => null }).mockReturnValue({ lean: async () => ({ levelChannelId: 'local' }) });
    expect(await deliverLevelUp(ctx)).toBe(false);
    expect(await deliverLevelUp(ctx)).toBe(true);
    channel.guildId = 'other';
    expect(await deliverLevelUp(ctx)).toBe(true);
    expect(send.mock.calls).toEqual([[{ content: 'level', allowedMentions: { parse: [] } }]]);
});
