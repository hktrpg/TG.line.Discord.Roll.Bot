jest.mock('node:child_process', () => ({ ...jest.requireActual('node:child_process'), execFile: jest.fn() }));
const { execFile } = require('node:child_process');
const funny = require('../roll/1-funny');
const run = inputStr => funny.rollDiceCommand({ mainMsg: inputStr.split(' '), inputStr });
test('search is a single literal argument without shell execution', async () => {
    expect(funny.prefixs()[0].first.test('YT')).toBe(true);
    execFile.mockImplementationOnce((_, args, opts, done) => done(null, { stdout: 'abcdefghijk\n' }));
    expect((await run('YT music & sounds')).text).toBe('https://www.youtube.com/watch?v=abcdefghijk');
    expect(execFile.mock.calls[0][1].at(-1)).toBe('ytsearch1:music & sounds');
    expect(execFile.mock.calls[0][2].shell).toBeUndefined();
});
test('no results, malformed IDs and link usage are distinct', async () => {
    execFile.mockImplementationOnce((_, args, opts, done) => done(null, { stdout: '' }));
    execFile.mockImplementationOnce((_, args, opts, done) => done(null, { stdout: 'invalid' }));
    expect((await run('.yt unknown')).text).toContain('找不到');
    expect((await run('.yt invalid')).text).toContain('暫時');
    expect((await run('YT https://youtu.be/abcdefghijk')).text).toContain('.video');
});
