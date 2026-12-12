const { createTranslator } = require('../modules/i18n/i18n');
const { rollDiceCommand } = require('../roll/1-funny');
test.each(['zh-tw', 'zh-hans', 'en'])('all upright, reversed, suit and court entries exist in %s', locale => {
    const t = createTranslator(locale);
    for (const [key, count] of Object.entries({ major_up: 22, major_down: 22, minor_up: 14, minor_down: 14, suits: 4 })) {
        expect(t('funny.read_' + key).split('|').filter(Boolean)).toHaveLength(count);
    }
});
test.each(['每日塔羅', '時間塔羅', '大十字塔羅'])('adds a reading to %s', async cmd => {
    const { text } = await rollDiceCommand({ mainMsg: [cmd], inputStr: cmd });
    expect(text).not.toMatch(/undefined|funny\.read_/);
    expect(text).toContain('。');
});
