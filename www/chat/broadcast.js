'use strict';

const reservedSocketEvents = new Set(['connect', 'connect_error', 'disconnect', 'disconnecting', 'newListener', 'removeListener']);
function emitChatMessage(io, roomNumber, message) {
    io.to(`chat-live:${roomNumber}`).emit('chatMessage', message);
    if (!reservedSocketEvents.has(roomNumber)) {
        io.to(`chat-room:${roomNumber}`).emit(roomNumber, message);
    }
}

async function loadb(io, records, rplyVal, message) {
    const baseTime = new Date(message.time).getTime(); // Ensure message.time is parsed as a Date object
    const messages = rplyVal.text.toString().match(/[\s\S]{1,2000}/g) || [];
    const namePrefix = 'HKTRPG -> ';
    const userName = String(message.name || 'Sad').slice(0, 50 - namePrefix.length).replace(/[\uD800-\uDBFF]$/, '');

    for (let i = 0; i < messages.length; i++) {
        const messageTime = new Date(baseTime + 1 + i); // Increment time by 1ms for each part
        const botMessage = {
            name: namePrefix + userName,
            msg: messages[i],
            time: messageTime,
            roomNumber: message.roomNumber
        };

        const savedMessage = await records.chatRoomPush(botMessage);
        emitChatMessage(io, message.roomNumber, savedMessage);
    }
}

module.exports = { loadb, emitChatMessage };
