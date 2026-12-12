jest.mock('node:child_process', () => ({ ...jest.requireActual('node:child_process'), execFile: jest.fn() }));
const { execFile } = require('node:child_process');
const funny = require('../roll/1-funny');
const run = inputStr => funny.rollDiceCommand({ mainMsg: inputStr.split(' '), inputStr });
test('search is a single literal argument without shell execution', async () => {
    expect(funny.prefixs()[0].first.test('YT')).toBe(true);
    execFile.mockImplementationOnce((_, args, opts, done) => done(null, { stdout: 'abcdefghijk\n' }));
    const response1 = await run('YT music & sounds');
    expect(response1.text).toBe('https://www.youtube.com/watch?v=abcdefghijk');
    expect(execFile.mock.calls[0][1].at(-1)).toBe('ytsearch1:music & sounds');
    expect(execFile.mock.calls[0][2].shell).toBeUndefined();
});
test('no results, malformed IDs and link usage are distinct', async () => {
    execFile.mockImplementationOnce((_, args, opts, done) => done(null, { stdout: '' }));
    execFile.mockImplementationOnce((_, args, opts, done) => done(null, { stdout: 'invalid' }));
    const response2 = await run('.yt unknown');
    expect(response2.text).toContain('找不到');
    const response3 = await run('.yt invalid');
    expect(response3.text).toContain('暫時');
    const response4 = await run('YT https://youtu.be/abcdefghijk');
    expect(response4.text).toContain('.video');
});
