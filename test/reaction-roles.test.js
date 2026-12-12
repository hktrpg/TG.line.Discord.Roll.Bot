'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../modules/discord/bot'), 'utf8');
function loadEvent(event) {
    const start = source.indexOf("client.on('" + event + "'");
    const end = source.indexOf('\n});', start);
    const client = { user: { id: 'bot' }, on: jest.fn() };
    const row = { detail: [{ emoji: '🌈', roleID: '<@&42>' }] };
    const findOne = () => Object.assign(Promise.resolve(row), { cache: () => Promise.resolve(row) });
    vm.runInNewContext(source.slice(start, end + 4), {
        client, schema: { roleReact: { findOne } }, checkMongodb: { isDbOnline: () => true },
        beginInFlightTask: () => 1, endInFlightTask() {}, isShuttingDown: false
    });
    return client.on.mock.calls[0][1];
}

test.each([['messageReactionAdd', 'add'], ['messageReactionRemove', 'remove']])('%s works on bot-seeded emoji', async (event, method) => {
    const fn = loadEvent(event);
    const roles = { add: jest.fn(), remove: jest.fn() };
    const fetch = jest.fn().mockResolvedValue({ roles });
    const reaction = { me: true, emoji: { name: '🌈' }, message: { id: 'message', guildId: 'g', guild: { members: { fetch } } } };
    await fn(reaction, { id: 'bot' });
    await fn(reaction, { id: 'other', bot: true });
    expect(fetch).not.toHaveBeenCalled();
    await fn(reaction, { id: 'player' });
    expect(fetch).toHaveBeenCalledWith('player');
    expect(roles[method]).toHaveBeenCalledWith('42');
});
