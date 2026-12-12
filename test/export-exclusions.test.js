const { exclusions, filterHistory } = require('../modules/roll-worker/export-exclusions');
test('literal case-insensitive terms remove content, embeds and quoted text without mutating history', () => {
    const words = exclusions('.discord html --limit 30 --exclude [OOC]|場 外');
    const quote = { contact: '[ooc] private' };
    const history = { totalSize: 4, sum_messages: [quote, { contact: 'rp', reply_to: quote },
        { embeds: [{ description: '場 外' }] }, { contact: 'OOC without brackets' }] };
    expect(filterHistory(history, words)).toEqual({ totalSize: 2, sum_messages: [
        { contact: 'rp', reply_to: null }, { contact: 'OOC without brackets' }] });
    expect(history.sum_messages[1].reply_to).toBe(quote);
    expect(filterHistory(history, exclusions('.discord txt'))).toBe(history);
});
test.each(['', 'a|', 'a'.repeat(81), 'a|'.repeat(10) + 'b'])('invalid lists fail closed', tail => {
    expect(exclusions('.discord txt --exclude ' + tail)).toBeNull();
});
