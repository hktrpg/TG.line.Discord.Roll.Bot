'use strict';

jest.mock('../modules/db/watchdog', () => ({ isDbOnline: () => true }));
jest.mock('../modules/db/schema', () => ({
    agendaAtHKTRPG: {
        countDocuments: async () => 0,
        find: () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) })
    }
}));
jest.mock('../modules/runtime/schedule', () => ({
    agenda: { schedule: jest.fn(), create: jest.fn(() => ({ repeatEvery() {}, async save() {} })) }
}));
jest.mock('../modules/patreon/veryImportantPerson', () => ({
    viplevelCheckUser: jest.fn(), viplevelCheckGroup: async () => 0
}));
jest.mock('../modules/chat/check', () => ({
    permissionErrMsg: ({ role }) => role < 3 ? 'denied' : '', flag: { ChkChannelManager: 3 }
}));

const { agenda } = require('../modules/runtime/schedule');
const vip = require('../modules/patreon/veryImportantPerson');
// Compile the real CommonJS wrapper (the module returns early when mongoURL is absent).
const filename = require.resolve('../roll/z_schedule');
const load = require('node:vm').compileFunction(require('node:fs').readFileSync(filename, 'utf8'),
    ['require', 'module', 'process'], { filename });
const fixture = { exports: {} };
load(id => require(id === './schedule-at-time' ? '../roll/schedule-at-time' : id),
    fixture, { env: { mongoURL: 'mongodb://localhost/unused' } });
const schedule = fixture.exports;

describe.each([['.at 5mins', 'schedule', 2], ['.cron 1230', 'create', 1]])('%s role parameters', (prefix, action, index) => {
    const invoke = (text, role = 3) => {
        const inputStr = prefix + '\n' + text;
        return schedule.rollDiceCommand({
            inputStr, mainMsg: inputStr.split(/\s+/), userid: 'u', groupid: 'g',
            channelid: 'c', botname: 'Discord', userrole: role, t: key => key
        });
    };
    beforeEach(() => {
        jest.clearAllMocks();
        vip.viplevelCheckUser.mockResolvedValue(1);
    });
    test.each([
        'name = Mira\nlink = https://example.org/m.png\nHello',
        'Hello\nname=Mira\nlink=https://example.org/m.png',
        'NAME\t= Mira\r\nlink=https://example.org/m.png\r\nHello'
    ])('removes only parameter lines from %s', async text => {
        await invoke(text);
        expect(agenda[action]).toHaveBeenCalledTimes(1);
        expect(agenda[action].mock.calls[0][index]).toMatchObject({
            roleName: 'Mira', imageLink: 'https://example.org/m.png', replyText: 'Hello'
        });
    });
    it('keeps VIP and completeness checks', async () => {
        await invoke('Hello\nname=Mira');
        vip.viplevelCheckUser.mockResolvedValue(0);
        await invoke('Hello\nname = Mira\nlink = https://example.org/m.png');
        expect(agenda[action]).not.toHaveBeenCalled();
    });
});
test('cron keeps the channel manager check', async () => {
    const result = await schedule.rollDiceCommand({
        inputStr: '.cron 1230 Hello', mainMsg: ['.cron', '1230', 'Hello'], groupid: 'g',
        botname: 'Discord', userrole: 1, t: key => key
    });
    expect(result.text).toBe('denied');
});
