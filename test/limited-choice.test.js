jest.mock('../roll/rollbase', () => ({ Dice: jest.fn(() => 1) }));
const funny = require('../roll/1-funny');
const run = inputStr => funny.rollDiceCommand({ inputStr, mainMsg: inputStr.split(' ') });

test.each(['排序', '隨機', 'choice'])('%s draws distinct positions', async cmd => {
    expect((await run(cmd + ' -n 2 A B C')).text).toContain('[ A, C ]');
});
test.each(['0', '-1', '3', '1.5', 'x'])('invalid count %s', async count => {
    expect((await run('choice -n ' + count + ' A B')).text).toContain('-n 2');
});
test('plain numeric choices are still options', async () => {
    expect((await run('choice 2 3 4')).text).toContain('→ 2');
});
