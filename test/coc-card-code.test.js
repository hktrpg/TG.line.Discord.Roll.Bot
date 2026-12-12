jest.mock('../modules/db/schema', () => ({}));
jest.mock('../modules/db/watchdog', () => ({}));
jest.mock('../roll/rollbase', () => ({ Dice: () => 3 }));
const { rollDiceCommand } = require('../roll/2-coc');
test('generated code round-trips through the character parser and validator', async () => {
    const result = await rollDiceCommand({ mainMsg: ['.cc7build', 'card', '米拉'] });
    expect(result.text).toMatch(/^\.char add name\[米拉\]~/);
    const filename = require.resolve('../roll/z_character');
    const source = require('node:fs').readFileSync(filename, 'utf8');
    const load = require('node:vm').compileFunction(source + '\nreturn { analysicInputCharacterCard, validateCharacterCardInput };',
        ['module', 'require', 'process'], { filename });
    const parser = load({}, id => id.startsWith('./') || /records|patreon/.test(id) ? {} : require(id), { env: { mongoURL: 'test' } });
    const card = await parser.analysicInputCharacterCard(result.text);
    expect(await parser.validateCharacterCardInput(card, key => key)).toBeNull();
    expect(card.state).toContainEqual({ name: 'HP', itemA: '10', itemB: '10' });
    expect(card.roll).toContainEqual({ name: 'CC_STR', itemA: 'cc {STR} STR' });
});
test('does not allow character field injection', async () => {
    const result = await rollDiceCommand({ mainMsg: ['.cc7build', 'card', 'x]~'] });
    expect(result.text).not.toContain('.char add');
});
