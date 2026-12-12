jest.mock('../modules/db/schema', () => ({}));
jest.mock('../modules/db/watchdog', () => ({}));
jest.mock('../roll/rollbase', () => ({ Dice: jest.fn() }));
const { Dice } = require('../roll/rollbase');
const { rollDiceCommand } = require('../roll/2-coc');
const check = async (roll, input = '80(1D6+1)') => {
    Dice.mockReset().mockReturnValueOnce(roll).mockReturnValue(3);
    const { text } = await rollDiceCommand({ mainMsg: ['cc', input, '技能'] });
    return text;
};
test.each([81, 100])('failure %i skips damage dice', async roll => {
    expect(await check(roll)).not.toContain('傷害');
    expect(Dice).toHaveBeenCalledTimes(1);
});
test.each([1, 16])('extreme %i reports both alternatives', async roll => {
    expect(await check(roll)).toMatch(/傷害 4.*滿骰 7.*貫穿 11/);
    expect(Dice.mock.calls).toEqual([[100], [6]]);
});
test('hard and regular success, negative modifiers, malformed input', async () => {
    expect(await check(17, '80(2d6-1)')).toContain('傷害 5');
    expect(await check(80)).not.toContain('貫穿');
    expect(await check(50, '80(0d6)')).toBe('');
    expect(await check(50, '80(999d6)')).toBe('');
});
