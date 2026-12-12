'use strict';

const { execFileSync } = require('node:child_process');
const cmd = require('../roll/faker');

test('real locale packages generate names and bounded cards without fetching any URLs', () => {
    // Use native Node for the ESM-only Faker dependency.
    const script = String.raw`
        const assert = require('node:assert/strict');
        const cmd = require('./roll/faker');
        const run = (...args) => cmd.rollDiceCommand({mainMsg: ['.faker', ...args], t: () => 'FICTION'});
        (async () => {
            const codes = '中 美 德 日 法 俄 韓 英 非 捷克 阿拉伯 希臘 印度 西班牙 希伯來 意大利 烏克蘭 越南'.split(' ');
            const names = 'Chinese US German Japan French Russian Korean English Afrikaans Czech Arabic Greek India Spanish Hebrew Italian Ukrainian Vietnamese'.split(' ');
            for (const [i, code] of codes.entries()) {
                const cards = await run('10', code, '男', 'card');
                assert.ok(cards.text.length < 2000, code);
                assert.equal(cards.text.match(/@example\.invalid/g).length, 10);
                assert.equal(cards.text.match(/\+000-\d{6}/g).length, 10);
                assert.equal(cards.text.match(/<https:\/\/cdn\.jsdelivr\.net\/gh\/faker-js\/assets-person-portrait\/male\//g).length, 10);
                const list = await run(names[i], 'FeMale', '2');
                assert.equal(list.text.split('\n').length, 2);
            }
            const single = await run();
            assert.ok(single.text.length > 0 && !single.text.includes('\n'));
        })().catch(error => { console.error(error); process.exitCode = 1; });
    `;
    execFileSync(process.execPath, ['-e', script], { cwd: require('node:path').resolve(__dirname, '..') });
});

test.each(['help', '-1', '0', '11', '2 3', '中 日', 'male female', 'card card', '../../other'])('unknown or ambiguous arguments show help: %s', async input => {
    const reply = await cmd.rollDiceCommand({ mainMsg: ['.faker', ...input.split(' ')], locale: 'en' });
    expect(reply.text).toContain('.faker 2');
    expect(reply.text).not.toContain('@example');
});

test('slash option maps directly to the text command', async () => {
    const slash = cmd.discordCommand[0];
    expect(await slash.execute({ options: { getString: () => null } })).toBe('.faker');
    expect(await slash.execute({ options: { getString: () => '2 male' } })).toBe('.faker 2 male');
});
