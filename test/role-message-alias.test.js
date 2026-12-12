'use strict';

jest.mock('../modules/db/schema.js', () => ({
    roleReact: { find: jest.fn(), findOne: jest.fn(), findOneAndDelete: jest.fn() }
}));
jest.mock('../modules/patreon/veryImportantPerson', () => ({}));
const schema = require('../modules/db/schema.js');
const filename = require.resolve('../roll/z_role.js');
const loaded = { exports: {} };
// Run the CommonJS guard with a fixture environment, without configuring a database.
require('node:vm').compileFunction(require('node:fs').readFileSync(filename, 'utf8'),
    ['module', 'require', 'process'], { filename })(loaded, require, { env: { mongoURL: 'test' } });
const role = loaded.exports;
beforeEach(() => jest.clearAllMocks());

const run = (command, options = {}) => role.rollDiceCommand({
    inputStr: command, mainMsg: command.split(/\s+/), userrole: 3, groupid: 'group',
    botname: 'Discord', t: key => key, ...options
});

test('matches just the two spellings, case insensitively', () => {
    const { first } = role.prefixs()[0];
    for (const text of ['.roleReact', '.roleReactMessage', '.rolereactmessage']) expect(first.test(text)).toBe(true);
    for (const text of ['.roleReactMessages', 'roleReactMessage', '.role']) expect(first.test(text)).toBe(false);
});

test('both forms share listing and group-scoped deletion', async () => {
    schema.roleReact.find.mockReturnValue({ lean: async () => [] });
    schema.roleReact.findOneAndDelete.mockResolvedValue({ serial: 2, message: 'example' });
    const a = await run('.roleReact show');
    const b = await run('.roleReactMessage show');
    expect(a).toEqual(b);
    expect(schema.roleReact.find).toHaveBeenCalledTimes(2);
    const result = await run('.roleReactmessage delete 2');
    expect(result.text).toBe('role.delete_success');
    expect(schema.roleReact.findOneAndDelete).toHaveBeenCalledWith({ groupid: 'group', serial: '2' });
});

test('alias accepts the existing message ID syntax', async () => {
    const doc = { detail: [], serial: 1, save: jest.fn().mockResolvedValue({}) };
    schema.roleReact.findOne.mockResolvedValue(doc);
    const reply = await run('.roleReactMessage add\n123456 🎨\n[[messageID]]\n789123');
    expect(reply).toMatchObject({ newRoleReactFlag: true, newRoleReactMessageId: '789123' });
    expect(doc.save).toHaveBeenCalledTimes(1);
});

test.each([{ userrole: 1 }, { groupid: '' }, { userrole: undefined }, { botname: 'Line' }])('keeps platform and permission checks %p', async options => {
    await run('.roleReactMessage delete 2', options);
    expect(schema.roleReact.findOneAndDelete).not.toHaveBeenCalled();
});
