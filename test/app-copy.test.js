'use strict';

const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const i18n = require('../modules/i18n/i18n');
const dice = require('../roll/rollbase');
const { userGrowthLines } = require('../modules/runtime/user-growth');

// Load the CommonJS module with its top-level return and an in-memory initiative list.
const init = { findOne: jest.fn() };
const filename = require.resolve('../roll/init');
const load = compileFunction(readFileSync(filename, 'utf8'), ['require', 'module', 'process'], { filename });
const commandModule = { exports: {} };
load(name => {
    if (name === '../modules/db/schema.js') return { init };
    if (name === './rollbase') return dice;
    return require(name);
}, commandModule, { env: { mongoURL: 'mock' } });
const initiative = commandModule.exports;

describe.each(['zh-tw', 'zh-hans', 'en'])('player-facing explanations (%s)', locale => {
    const t = i18n.createTranslator(locale);
    const roll = inputStr => dice.rollDiceCommand({ locale, inputStr, mainMsg: inputStr.split(' ') }).text;
    const run = async inputStr => {
        const reply = await initiative.rollDiceCommand({
            locale, inputStr, groupid: 'test', mainMsg: inputStr.split(' ')
        });
        return reply.text;
    };

    test('the dice guide gives working examples, including the reroll operator', () => {
        const guide = t('help.base');
        expect(guide).toContain('8[3+5]+1 = 9');
        expect(guide).toContain('dddr 2d6');
        expect(guide).toContain('.rr 1d10r=1');
        expect(roll('.rr 1d10r=1')).toMatch(/ = (?:[2-9]|10)$/);
        expect(roll('5 3d6').match(/^\d+# /gm)).toHaveLength(5);
        expect(roll('(2d6+1)*2')).toMatch(/\+1\) \* 2 = \d+$/);
        expect(dice.getHelpMessage({ locale })).toContain('30');
    });

    test('both ends of each advertised range are allowed', () => {
        expect(roll('1d1')).toContain('1[1] = 1');
        expect(roll('1000d6')).toContain(t('rollbase.errors.display_limit'));
        expect(roll('1d90000000')).toMatch(/ = \d+$/);
        for (const command of ['0d6', '1001d6']) {
            expect(roll(command)).toMatch(/1\D+1000.*2d6/);
        }
        for (const command of ['1d0', '1d90000001']) {
            expect(roll(command)).toMatch(/1\D+90000000.*1d20/);
        }
    });

    test('the initiative instructions match the commands and turn marker', async () => {
        init.findOne.mockResolvedValueOnce(null);
        expect(await run('.init')).toContain('.in 1d20+3');
        const table = { active: true, round: 1, turn: 0, list: [{ name: 'Alex', result: 15 }], save: jest.fn() };
        init.findOne.mockResolvedValue(table);
        expect(await run('.init round 0')).toContain('.init round 3');
        expect(await run('.init stats')).toContain('.init stats');
        expect(await run('.init missing')).toContain('.init');
        expect(table.save).not.toHaveBeenCalled();
        expect(await run('.init next')).toContain('Alex - 15 ◀');
        expect(table.round).toBe(2);
        await run('.init stats Alex poisoned');
        expect(table.list[0].status).toBe('poisoned');
        await run('.init stats Alex');
        expect(table.list[0].status).toBeUndefined();
    });

    test('a missing date, an unreadable total and zero accounts have distinct explanations', () => {
        const dates = t('admin.state_report.users_missing_dates');
        const unreadable = t('admin.state_report.users_unavailable');
        const row = { _id: 'line', total: 4, current: 1, sincePrevious: 3 };
        expect(dates).not.toBe(unreadable);
        expect(userGrowthLines(null, t)[0]).toContain(unreadable);
        expect(userGrowthLines([], t)[3]).toBe('0 (+0, —) / 0 (+0, —)');
        expect(userGrowthLines([{ ...row, missing: true }], t)[3]).toBe('4 · ' + dates);
        const lines = userGrowthLines([row], t);
        expect(lines[1]).toMatch(/÷.*100%.*—/);
        expect(lines[3]).toContain('4 (+1, +33.33%)');
    });

    test('personal history and server processing are explained together', () => {
        const view = name => t('www.views.roll_' + name);
        const guide = view('readme_html');
        for (const text of [guide, view('personal_notice'), view('clear_personal_body')]) {
            expect(text).toMatch(/瀏覽器|浏览器|browser/i);
            expect(text).toMatch(/伺服器|服务器|server/i);
            expect(text).not.toMatch(/不[會会]上[傳传]|never uploaded|device only/i);
        }
        expect(view('clear_personal_body')).toMatch(/無法復原|无法恢复|cannot restore/i);
        for (const key of ['tab_common', 'join_room', 'quick_commands', 'download_log', 'btn_clear']) {
            expect(guide).toContain(view(key));
        }
    });
});
