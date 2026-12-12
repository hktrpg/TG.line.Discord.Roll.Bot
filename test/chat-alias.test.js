const fs = require('node:fs');
const filename = require.resolve('../roll/openai');
const source = fs.readFileSync(filename, 'utf8');
const mod = { exports: {} };
function dependencies(id) {
    if (id.includes('/pool')) return { getPool: () => ({}) };
    if (id.includes('dotenv-preserve')) return { loadDotenvPreserving() {} };
    if (id.includes('handleMessage')) return { getReplyContent: async () => '' };
    if (id.includes('patreon') || ['openai', 'tesseract.js', 'mammoth', 'gpt-tokenizer'].includes(id)) return {};
    return require(id);
}
const chat = require('node:vm').compileFunction(source + '\nreturn chatAi;', ['module', 'require', 'process'], { filename })(
    mod, dependencies, { env: { ROLL_WORKER_MODE: 'true', ROLL_WORKER_TEST_NO_OPENAI: 'true' } });
chat.handleChatAi = jest.fn(async text => text);
const run = (inputStr, replyContent) => mod.exports.rollDiceCommand({
    inputStr, mainMsg: inputStr.split(' '), botname: 'Discord', userid: 'a', replyContent
});
test('precise alias routes a follow-up with explicit reply context but retains no earlier prompts', async () => {
    const regex = mod.exports.prefixs()[0].first;
    expect(regex.test('.chat')).toBe(true);
    expect(regex.test('.chatroom')).toBe(false);
    const response1 = await run('.CHAT next', 'previous');
    expect(response1.text).toBe('.ai previous\nnext');
    const response2 = await run('.chat new');
    expect(response2.text).toBe('.ai new');
    expect(chat.handleChatAi.mock.calls[0][3]).toBe('LOW');
});
test('help and bare worker calls do not invoke the model', async () => {
    chat.handleChatAi.mockClear();
    const response3 = await run('.chat help');
    expect(response3.text).toContain('.ai');
    const response4 = await run('.chat');
    expect(response4.needsLocal).toBe(true);
    expect(chat.handleChatAi).not.toHaveBeenCalled();
});
