'use strict';

jest.mock('../modules/db/schema.js', () => ({}));
jest.mock('../modules/patreon/veryImportantPerson.js', () => ({ viplevelCheckUser: jest.fn().mockResolvedValue(0) }));
jest.mock('../modules/roll-worker/safe-fetch', () => ({ safeFetchText: jest.fn() }));

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { safeFetchText } = require('../modules/roll-worker/safe-fetch');
const { rollDiceCommand } = require('../roll/z-story-teller');
const { convertLegacyStory } = require('../utils/story-legacy');

const original = [
    '[meta] author "Test"',
    '#setting',
    '{cal: hp 10}',
    '{cal: mp 20}',
    '{cal: name none}',
    '=====================',
    '#1',
    '{title} Start',
    '{content} {ask: name} Hi {show: name} HP={show: HP}',
    '{choice1} Blocked {if: HP >10} {goto: #2} {cal: hp -99}',
    '{choice2} Enter {if: HP >=10} {goto: #2} {cal: HP +1} {cal: SAN -2} {cal: MP *2}',
    '{choice} Finish {if: HP ==10} {goto: #end}',
    '#2',
    '{title:Inside}',
    '{content} SAN={show: san} MP={show: mp}',
    '{choice} Leave {goto: #end} {cal: hp -1} {cal: hp *2} {cal: hp /4}',
    '#end',
    '{title} Final',
    '{content} {show: name} HP={show: hp}'
].join('\r\n');

test('imports legacy choices, exports RUN_DESIGN, updates and plays through the ending', async () => {
    const alias = 'legacy-' + randomUUID();
    const run = (...args) => rollDiceCommand({ mainMsg: ['.st', ...args], userid: alias, botname: 'Discord' });
    const upload = (action, text) => {
        safeFetchText.mockResolvedValueOnce({ text });
        return rollDiceCommand({
            mainMsg: ['.st', action, alias], userid: alias, botname: 'Discord',
            storyAttachmentMeta: { url: 'https://example.invalid/story.txt', filename: 'story.txt', size: Buffer.byteLength(text) }
        });
    };
    let exported;
    try {
        const bad = await upload('import', original.replace('hp /4', 'hp /0'));
        expect(bad.text).toContain('16');
        const missing = await upload('import', original.slice(original.indexOf('#setting')));
        expect(missing.text).toMatch(/作者|author/i);
        const imported = await upload('import', original);
        expect(imported.buttonCreate).toEqual(['.st start ' + alias]);
        const output = await run('export', alias);
        [exported] = output.dmFileLink;
        const text = fs.readFileSync(exported, 'utf8');
        expect(text).toContain('ifs=hp>=10 | cal=hp+1,san-2,mp*2');
        const updated = await upload('update', text);
        expect(updated.buttonCreate).toEqual(['.st start ' + alias]);
        await run('start', alias);
        const start = await run('set', 'name', 'Ada');
        expect(start.text).toContain('Hi Ada HP=10');
        expect(start.buttonCreate).toEqual(['.st goto 2a', '.st goto 1']);
        const inside = await run('goto', '2');
        expect(inside.text).toContain('SAN=-2 MP=40');
        const end = await run('goto', '1');
        expect(end.text).toContain('Ada HP=5');
        expect(end.buttonCreate).toEqual(['.st end']);
    } finally {
        if (exported) fs.rmSync(exported, { force: true });
        fs.rmSync(path.join(__dirname, '../roll/storyTeller', alias + '.json'), { force: true });
    }
});

test.each([
    ['{cal: hp 10}', '{cal: __proto__ 10}', 3],
    ['{cal: hp 10}', '{cal: constructor 10}', 3],
    ['{goto: #2}', '{goto: #404}', 10],
    ['{if: HP >10}', '{if: hp.run()}', 10],
    ['{cal: HP +1}', '{cal: HP +foo}', 11],
    ['{cal: hp /4}', '{cal: hp /0}', 16],
    ['#2\r\n{title:Inside}', '#1\r\n{title:Inside}', 13]
])('rejects malformed input %s → %s at the source line', (from, to, line) => {
    expect(convertLegacyStory(original.replace(from, to))).toEqual({ line });
});
