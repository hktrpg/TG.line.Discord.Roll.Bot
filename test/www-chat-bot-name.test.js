'use strict';
const { loadb } = require('../www/chat/broadcast');

test.each(['a'.repeat(50), 'a'.repeat(39) + '😀' + 'b'.repeat(9)])(
    'bot replies remain valid with a long user name', async name => {
        const records = { chatRoomPush: jest.fn(async msg => {
            if (msg.name.length > 50 || /[\uD800-\uDBFF]$/.test(msg.name)) throw new Error('invalid bot name');
            return { ...msg, _id: 'id' };
        }) };
        const emit = jest.fn();
        const io = { to: jest.fn(() => ({ emit })) };
        await loadb(io, records, { text: 'result' }, { name, time: new Date(), roomNumber: 'room' });
        expect(records.chatRoomPush).toHaveBeenCalledTimes(1);
        expect(emit).toHaveBeenCalledWith('chatMessage', expect.objectContaining({ _id: 'id', roomNumber: 'room' }));
        expect(emit).toHaveBeenCalledWith('room', expect.objectContaining({ _id: 'id' }));
    }
);
