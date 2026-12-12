'use strict';

const { distribution, percent } = require('../utils/dice-distribution');
const cmd = require('../roll/anydice');
const i18n = require('../modules/i18n/i18n');

beforeAll(async () => { await i18n.init(); });

test('exact counts for 2d6, modifiers, mixed dice and a constant die', () => {
    expect(distribution('1d6+d6-2')).toEqual({
        min: 0, max: 10, mean: 5, counts: [1n, 2n, 3n, 4n, 5n, 6n, 5n, 4n, 3n, 2n, 1n], total: 36n
    });
    expect(distribution('D4+2D6+3')).toMatchObject({ min: 6, max: 19, total: 144n, mean: 12.5 });
    expect(distribution('2d1-5').counts).toEqual([1n]);
});

test('keep-highest counts agree with exhaustive enumeration even on ties', () => {
    const expected = Array.from({ length: 16 }, () => 0n);
    for (let n = 0; n < 1296; n++) {
        const roll = [0, 1, 2, 3].map(i => Math.floor(n / 6 ** i) % 6);
        expected[roll.reduce((a, b) => a + b) - Math.min(...roll)]++;
    }
    expect(distribution('4d6kh3').counts).toEqual(expected);
    expect(distribution('d4+2d6kh1+1').total).toBe(144n);
});

test('large rolls remain exact with bounded storage', () => {
    const { counts, total } = distribution('20d100');
    expect(total).toBe(100n ** 20n);
    expect(counts).toHaveLength(1981);
    expect(percent(counts[0], total)).toBe('<0.01%');
    expect(percent(total - 1n, total)).toBe('>99.99%');
});

test.each(['', 'd', '1d0', '2d6++2', 'd6-', 'd6kh0', 'd6kh2', '11d6kh2', 'd6+20d6', '1000000d6', '2d101', '1+1', 'd6*2'])('rejects %s', value => {
    expect(distribution(value)).toBeNull();
});

test('cumulative percentages include the requested value across pages', async () => {
    const run = args => cmd.rollDiceCommand({ mainMsg: ['.anydice', ...args.split(' ')], locale: 'en' });
    const low = await run('1d100 atmost 2');
    const high = await run('1d100 atleast 2');
    expect(low.text).toContain('≤ 21   21.00%');
    expect(low.text).toContain('.anydice 1d100 atmost 3');
    expect(high.text).toContain('≥ 21   80.00%');
    const six = await run('2d6');
    expect(six.text).toContain('Mean 7.00');
    expect(six.text).toContain('= 7   16.67%');
    expect(cmd.prefixs()[0].first.test('.anydice')).toBe(true);
    expect(await cmd.discordCommand[0].execute({ options: { getString: () => '2d6' } })).toBe('.anydice 2d6');
});
