const { systemCardExamples } = require('../views/common/cardManager');
const fate = require('../roll/fate');
const dice = require('../roll/rollbase');
test('all demo buttons resolve into supported dice commands', async () => {
    const cards = systemCardExamples();
    expect(new Set(cards.map(card => card._id)).size).toBe(2);
    for (const card of cards) {
        expect(card.public).toBe(false);
        for (const roll of card.roll) {
            const inputStr = roll.itemA.replaceAll(/\{(.*?)\}/g, (_, key) => card.state.find(item => item.name === key).itemA);
            const engine = inputStr.startsWith('.') ? fate : dice;
            const result = await engine.rollDiceCommand({ inputStr, mainMsg: [inputStr] });
            expect(result.text).toBeTruthy();
        }
    }
});
test('sample edits do not mutate future samples', () => {
    systemCardExamples()[0].state[0].itemA = '0';
    expect(systemCardExamples()[0].state[0].itemA).toBe('12');
});
