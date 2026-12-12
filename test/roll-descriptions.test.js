const { rollDiceCommand } = require('../roll/rollbase');
const run = inputStr => rollDiceCommand({ inputStr, mainMsg: inputStr.split(' ') }).text;
test('matches final total and does not disclose other labels', () => {
    expect(run('1d1+2 --on 1:一|3:命中 目標')).toMatch(/= 3 命中 目標$/);
    expect(run('1d1 --on 2:未中')).not.toContain('未中');
});
test('multiple rolls label each occurrence separately', () => {
    expect(run('2 1d1 --on 1:一次').match(/一次/g)).toHaveLength(2);
});
test('ordinary descriptions and invalid mappings', () => {
    expect(run('1d1 大成功')).toContain('大成功');
    expect(run('1d1 --on 1:甲|1:乙')).toContain('1d100');
});
