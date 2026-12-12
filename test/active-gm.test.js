jest.mock('../modules/db/schema', () => ({ trpgDarkRolling: { findOne: jest.fn(), findOneAndUpdate: jest.fn() } }));
jest.mock('../modules/db/records', () => ({}));
process.env.mongoURL = 'test';
const { trpgDarkRolling } = require('../modules/db/schema');
const { getCurrentGroupGms } = require('../modules/roll-worker/dark-rolling');
const { rollDiceCommand } = require('../roll/z_DDR_darkRollingToGM');
const group = { trpgDarkRollingfunction: [{ userid: 'a', serial: 0 }, { userid: 'b', serial: 1 }] };
trpgDarkRolling.findOne.mockReturnValue({ lean: async () => group });
test('only managers select registered recipients, guarded against concurrent removal', async () => {
    const run = (userrole, id) => rollDiceCommand({ mainMsg: ['.drgm', 'focus', id], botname: 'Discord', userrole, channelid: 'c', groupid: 'g' });
    await run(1, '1');
    await run(2, '2');
    expect(trpgDarkRolling.findOneAndUpdate).not.toHaveBeenCalled();
    await run(2, '0');
    expect(trpgDarkRolling.findOneAndUpdate).toHaveBeenCalledWith({ groupid: 'c', trpgDarkRollingfunction: { $elemMatch: { userid: 'a', serial: 0 } } },
        { $set: { activeGmId: 'a' } }, expect.anything());
    await run(2, 'all');
    expect(trpgDarkRolling.findOneAndUpdate).toHaveBeenLastCalledWith({ groupid: 'c' }, { $unset: { activeGmId: 1 } }, expect.anything());
});
test('delivery checks live membership and never widens a stale selection', async () => {
    expect(await getCurrentGroupGms('c')).toHaveLength(2);
    group.activeGmId = 'b';
    expect(await getCurrentGroupGms('c')).toEqual([{ userid: 'b', serial: 1 }]);
    group.activeGmId = 'removed';
    expect(await getCurrentGroupGms('c')).toEqual([]);
});
