const fs = require('node:fs');
const vm = require('node:vm');
test('typing is throttled and scoped by server membership with no draft or identity', () => {
    const src = fs.readFileSync(require.resolve('../modules/core-www'), 'utf8');
    const emit = jest.fn();
    const handlers = {};
    const socket = { rooms: new Set(['chat-live:a']), on: (event, fn) => { handlers[event] = fn; },
        to: jest.fn(() => ({ volatile: { emit } })) };
    vm.runInNewContext(src.slice(src.indexOf('let nextTypingAt'), src.indexOf('async function leaveChatRooms')), { socket, chatRoomPrefix: 'chat-live:' });
    handlers.roomTyping('b');
    handlers.roomTyping({ room: 'a' });
    handlers.roomTyping('a', 'secret draft');
    handlers.roomTyping('a');
    expect(socket.to.mock.calls).toEqual([['chat-live:a']]);
    expect(emit.mock.calls).toEqual([['roomTyping', 'a']]);
});
test('wrong-room signals stay hidden and valid hints expire', () => {
    const src = fs.readFileSync(require.resolve('../views/index.html'), 'utf8');
    const indicator = { hidden: true };
    let handler, expire;
    vm.runInNewContext(src.slice(src.indexOf('let typingTimer;'), src.indexOf("state.socket.on('online'")), {
        state: { socket: { on: (_, fn) => { handler = fn; } }, readyRoom: 'a' }, chatroomManager: { currentRoom: 'a' },
        CONFIG: { PERSONAL_ROOM: 'me' }, document: { getElementById: () => indicator, documentElement: { lang: 'en' } },
        setTimeout: fn => { expire = fn; }, clearTimeout() {}
    });
    handler('b');
    expect(indicator.hidden).toBe(true);
    handler('a');
    expect(indicator.hidden).toBe(false);
    expire();
    expect(indicator.hidden).toBe(true);
});
