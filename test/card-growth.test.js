jest.mock('../modules/db/schema', () => ({
    characterGpSwitch: { findOne: jest.fn() }, characterCard: { findOne: jest.fn() }
}));
jest.mock('../modules/db/watchdog', () => ({}));
jest.mock('../roll/rollbase', () => ({ Dice: jest.fn() }));
const { characterGpSwitch, characterCard } = require('../modules/db/schema');
const { Dice } = require('../roll/rollbase');
const { rollDiceCommand } = require('../roll/2-coc');
const run = () => rollDiceCommand({ mainMsg: ['.dp', 'char', '偵查'], groupid: 'g', channelid: 'room', userid: 'u' });
test('requires active card belonging to the caller', async () => {
    await run();
    expect(characterCard.findOne).not.toHaveBeenCalled();
    characterGpSwitch.findOne.mockResolvedValue({ cardId: 'id' });
    const state = Object.freeze({ name: '偵查', itemA: '98' });
    characterCard.findOne.mockResolvedValue({ state: [state] });
    Dice.mockReturnValueOnce(96).mockReturnValueOnce(4);
    const result = await run();
    expect(characterGpSwitch.findOne).toHaveBeenCalledWith({ id: 'u', gpid: 'room' });
    expect(characterCard.findOne).toHaveBeenCalledWith({ _id: 'id', id: 'u' });
    expect(result.text).toContain('102');
    expect(state.itemA).toBe('98');
});
