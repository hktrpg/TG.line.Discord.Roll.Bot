jest.mock('../roll/rollbase', () => ({ Dice: jest.fn(() => 1) }));
const funny = require('../roll/1-funny');
const run = inputStr => funny.rollDiceCommand({ inputStr, mainMsg: inputStr.split(' ') });

test.each(['排序', '隨機', 'choice'])('%s draws distinct positions', async cmd => {
    const response1 = await run(cmd + ' -n 2 A B C');
    expect(response1.text).toContain('[ A, C ]');
});
test.each(['0', '-1', '3', '1.5', 'x'])('invalid count %s', async count => {
    const response2 = await run('choice -n ' + count + ' A B');
    expect(response2.text).toContain('-n 2');
});
test('plain numeric choices are still options', async () => {
    const response3 = await run('choice 2 3 4');
    expect(response3.text).toContain('→ 2');
});
