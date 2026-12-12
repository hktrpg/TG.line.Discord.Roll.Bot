jest.mock('../modules/db/schema', () => ({
    bcdiceRegedit: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn() }
}));
const { DynamicLoader } = require('bcdice');
const { bcdiceRegedit } = require('../modules/db/schema');
// Load the actual CommonJS wrapper, including its top-level environment guard.
const filename = require.resolve('../roll/z_bcdice');
const loaded = { exports: {} };
require('node:vm').compileFunction(require('node:fs').readFileSync(filename, 'utf8'),
    ['module', 'require', 'process'], { filename })(loaded, require, { env: { mongoURL: 'test' } });
const { rollDiceCommand } = loaded.exports;
const run = (inputStr, userrole = 3, groupid = "g") => rollDiceCommand({ inputStr, mainMsg: inputStr.split(' '), groupid, channelid: 'c', botname: 'Discord', userrole });

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(DynamicLoader.prototype, 'dynamicLoad').mockImplementation(async id => ({ HELP_MESSAGE: id, eval: () => ({ text: id }) }));
});
test('channel managers cannot change guild settings and DMs cannot register', async () => {
    await run('.bc server HeroScale', 2);
    await run('.bc server HeroScale', 3, '');
    await run('.bc server delete', 1);
    expect(bcdiceRegedit.findOneAndUpdate).not.toHaveBeenCalled();
    expect(bcdiceRegedit.findOneAndDelete).not.toHaveBeenCalled();
});
test('guild admin updates only the guild record', async () => {
    await run('.bc server HeroScale');
    expect(bcdiceRegedit.findOneAndUpdate).toHaveBeenCalledWith({ botname: 'Discord', channelid: 'guild:g' }, { trpgId: 'HeroScale' }, expect.anything());
    await run('.bc server delete');
    expect(bcdiceRegedit.findOneAndDelete).toHaveBeenCalledWith({ botname: 'Discord', channelid: 'guild:g' });
});
test('use local overrides before looking up this guild only', async () => {
    bcdiceRegedit.findOne.mockResolvedValueOnce({ trpgId: 'local' }).mockResolvedValueOnce(null).mockResolvedValueOnce({ trpgId: 'other' });
    const response1 = await run('.bc 1d6');
    expect(response1.text).toEqual('local');
    expect(bcdiceRegedit.findOne).toHaveBeenCalledTimes(1);
    const response2 = await run('.bc dicehelp', 1, 'g2');
    expect(response2.text).toEqual('other');
    expect(bcdiceRegedit.findOne).toHaveBeenLastCalledWith({ botname: 'Discord', channelid: 'guild:g2' });
});
