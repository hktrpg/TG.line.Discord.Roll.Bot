const characterCard = { findOne: jest.fn() };
const characterGpSwitch = { findOne: jest.fn() };
function dependencies(id) {
    if (id.includes('/schema')) return { characterCard, characterGpSwitch };
    if (id.startsWith('./') || id.includes('/records') || id.includes('/patreon')) return {};
    return require(id);
}
// Load the actual CommonJS wrapper, including its top-level environment guard.
const filename = require.resolve('../roll/z_character');
const loaded = { exports: {} };
require('node:vm').compileFunction(require('node:fs').readFileSync(filename, 'utf8'),
    ['module', 'require', 'process'], { filename })(loaded, dependencies, { env: { mongoURL: 'test' } });
const { rollDiceCommand } = loaded.exports;
const run = async value => {
    characterGpSwitch.findOne.mockResolvedValue({ cardId: 'a' });
    characterCard.findOne.mockResolvedValue({ id: 'player', name: 'Mira', state: [{ name: 'DB', itemA: value }] });
    const inputStr = '.ch roll cc {db}';
    return rollDiceCommand({ inputStr, mainMsg: inputStr.split(' '), userid: 'player', groupid: 'g', channelid: 'room' });
};
test('routes the resolved numeric field through the normal cc pipeline', async () => {
    expect(await run('65')).toMatchObject({ characterReRoll: true, characterReRollItem: 'cc 65 DB', characterName: 'Mira' });
    expect(characterGpSwitch.findOne).toHaveBeenCalledWith({ id: 'player', gpid: 'room' });
});
test.each(['1d4', '42\n.ch show', ''])('rejects non-percentage value %s', async value => {
    const response1 = await run(value);
    expect(response1.characterReRoll).toBe(false);
});
