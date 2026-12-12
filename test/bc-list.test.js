jest.mock('../modules/db/schema', () => ({
    bcdiceRegedit: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn() }
}));
jest.mock('../modules/chat/check', () => ({ permissionErrMsg: jest.fn(), flag: { ChkChannelManager: 1 } }));
const { bcdiceRegedit } = require('../modules/db/schema');
const { permissionErrMsg } = require('../modules/chat/check');
// Load the actual CommonJS wrapper, including its top-level environment guard.
const filename = require.resolve('../roll/z_bcdice');
const loaded = { exports: {} };
require('node:vm').compileFunction(require('node:fs').readFileSync(filename, 'utf8'),
    ['module', 'require', 'process'], { filename })(loaded, require, { env: { mongoURL: 'test' } });
const { rollDiceCommand } = loaded.exports;
const run = inputStr => rollDiceCommand({ inputStr, mainMsg: inputStr.split(' '), groupid: 'g', channelid: 'c', botname: 'Discord', userrole: 3 });

test('real installed systems, paging and invalid pages', async () => {
    const { text: first } = await run('.bc');
    expect(first).toContain('1/');
    expect(first).toContain(' · ');
    expect(first.length).toBeLessThan(2000);
    const response1 = await run('.bc list 2');
    expect(response1.text).toContain('2/');
    const response2 = await run('.bc list -1');
    expect(response2.text).not.toContain('\n');
});
test('set inherits use permissions and writes only validated systems', async () => {
    permissionErrMsg.mockReturnValueOnce('denied');
    const response3 = await run('.bc set HeroScale');
    expect(response3.text).toBe('denied');
    expect(bcdiceRegedit.findOneAndUpdate).not.toHaveBeenCalled();
    const { DynamicLoader } = require('bcdice');
    jest.spyOn(DynamicLoader.prototype, 'dynamicLoad').mockResolvedValue({ HELP_MESSAGE: 'ok' });
    bcdiceRegedit.findOneAndUpdate.mockResolvedValue({ trpgId: 'HeroScale' });
    await run('.bc set HeroScale');
    expect(bcdiceRegedit.findOneAndUpdate).toHaveBeenCalledWith({ botname: 'Discord', channelid: 'c' }, { trpgId: 'HeroScale' }, expect.anything());
});
