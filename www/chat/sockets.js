'use strict';

const records = require('../../modules/db/records');
const security = require('../../utils/security');
const { safeSocketHandler } = security;
const { limitRaterChatRoom } = require('../limits');
const { i18n } = require('../locale');
const messages = require('./messages');
const { loadb } = require('./broadcast');

function getUserFriendlyError(error, locale) {
    const t = i18n.createTranslator(locale || i18n.DEFAULT_LOCALE);
    const errorKeyMap = {
        'Invalid message format': 'www.chat_validation.invalid_format',
        'Invalid name type': 'www.chat_validation.invalid_name_type',
        'Invalid message type': 'www.chat_validation.invalid_message_type',
        'Invalid room number type': 'www.chat_validation.invalid_room_type',
        'Invalid name length (1-50 characters)': 'www.chat_validation.invalid_name_length',
        'Invalid message length (1-2000 characters)': 'www.chat_validation.invalid_message_length',
        'Suspicious content detected': 'www.chat_validation.suspicious_content',
        'Invalid room number': 'www.chat_validation.invalid_room_number'
    };

    const key = errorKeyMap[error];
    if (key) {
        return t(key);
    }
    return t('www.chat_validation.invalid_generic', { error });
}

function start(io) {
    let onlineCount = 0;
    messages.listen(io, records);

    async function connect(socket) {
        // 有連線發生時增加人數
        onlineCount++;
        // Room names remain join-by-name, but unrelated clients must not receive their events.
        if (socket.handshake.query?.chatHistoryProtocol !== '3') {
            await socket.join('chat-room:公共房間');
        }
        // 發送人數給網頁
        io.emit("online", onlineCount);
        // 發送紀錄最大值
        socket.emit("maxRecord", records.chatRoomGetMax());
        let roomHistoryGeneration = 0;
        // Older clients expect unsolicited public-room history on connection.
        // Newer clients request their current room after chatReady.
        if (!['2', '3'].includes(socket.handshake.query?.chatHistoryProtocol)) {
            const initialHistoryGeneration = roomHistoryGeneration;
            setTimeout(async () => {
                try {
                    if (initialHistoryGeneration !== roomHistoryGeneration) return;
                    const msgs = await records.chatRoomGet("公共房間");
                    if (initialHistoryGeneration !== roomHistoryGeneration) return;
                    socket.emit("chatRecord", msgs, "公共房間");
                } catch (error) {
                    if (initialHistoryGeneration !== roomHistoryGeneration) return;
                    console.error('[Web Server] Failed to get chat room messages:', error);
                    socket.emit("chatRecord", [], "公共房間", { error: true });
                }
            }, 200);
        }


        socket.on("greet", () => {
            socket.emit("greet", onlineCount);
        });

        socket.on("send", safeSocketHandler('send', async (msg, acknowledge) => {
            const reply = (result) => { if (typeof acknowledge === 'function') acknowledge(result); };
            if (await limitRaterChatRoom(socket.handshake.address)) { reply({ ok: false, code: 'rejected' }); return; }

            // 🔒 使用安全的輸入驗證
            const validation = security.validateChatMessage(msg);
            if (!validation.valid) {
                console.warn('[Web Server] 🔒 Invalid chat message:', validation.error,
                    'from IP:', socket.handshake.address,
                    'msg data:', JSON.stringify(msg).slice(0, 200));

                // Send user-friendly error message to client
                const userFriendlyError = getUserFriendlyError(validation.error, socket._hktrpgLocale);
                socket.emit('error', {
                    message: userFriendlyError,
                    code: validation.error.replaceAll(/\s+/g, '_').toUpperCase(),
                    originalError: validation.error
                });
                reply({ ok: false, code: 'rejected' });
                return;
            }

            // 🔒 修復：使用正確的欄位名 msg 和 roomNumber
            const { name, msg: text, roomNumber } = validation.data;
            const time = new Date(); // Use server's time for accuracy
            // Prefer per-message page lang; fall back to socket handshake lang
            const locale = i18n.normalizeLocale(
                (typeof msg.lang === 'string' && msg.lang) || socket._hktrpgLocale
            );
            socket._hktrpgLocale = locale;

            const payload = {
                name: name,
                msg: '\n' + text, // keep leading newline as before
                time: time,
                roomNumber: roomNumber,  // 🔒 修復：使用 roomNumber
                locale
            };

            try {
                await records.chatRoomPush(payload);
                reply({ ok: true });
            } catch (error) {
                console.error('[Web Server] Chat message save failed:', error?.message || error);
                reply({ ok: false, code: 'unconfirmed' });
            }
        }));

        let roomJoinChain = Promise.resolve();
        const chatRoomPrefix = socket.handshake.query?.chatHistoryProtocol === '3' ? 'chat-live:' : 'chat-room:';
        async function leaveChatRooms() {
            for (const room of socket.rooms) {
                if (room.startsWith(chatRoomPrefix)) await socket.leave(room);
            }
        }
        socket.on("leaveRoom", () => {
            roomHistoryGeneration++;
            roomJoinChain = roomJoinChain.then(leaveChatRooms).catch(error => {
                console.error('[Web Server] Failed to leave chat room:', error?.message || error);
            });
        });
        socket.on("newRoom", (msg, request, acknowledge) => {
            if (typeof request === 'function') { acknowledge = request; request = null; }
            const requestId = Number.isSafeInteger(request?.requestId) ? request.requestId : null;
            const generation = ++roomHistoryGeneration;
            const reply = (result) => { if (typeof acknowledge === 'function') acknowledge(result); };
            roomJoinChain = roomJoinChain.then(async () => {
                if (generation !== roomHistoryGeneration) { reply({ ok: false }); return; }
                if (await limitRaterChatRoom(socket.handshake.address)) { reply({ ok: false }); return; }
                if (generation !== roomHistoryGeneration) { reply({ ok: false }); return; }
                // Reject objects that could be interpreted as MongoDB operators.
                if (typeof msg !== 'string') { reply({ ok: false }); return; }
                const roomNumber = msg.trim();
                if (!roomNumber || roomNumber.length > 50) {
                    socket.emit("chatRecord", [], msg);
                    reply({ ok: false });
                    return;
                }
                await leaveChatRooms();
                await socket.join(chatRoomPrefix + roomNumber);
                if (generation !== roomHistoryGeneration) { reply({ ok: false }); return; }
                reply({ ok: true, room: roomNumber });
                setTimeout(async () => {
                    try {
                        if (generation !== roomHistoryGeneration) return;
                        const msgs = await records.chatRoomGet(roomNumber);
                        if (generation !== roomHistoryGeneration) return;
                        socket.emit("chatRecord", msgs, roomNumber, { requestId });
                    } catch (error) {
                        if (generation !== roomHistoryGeneration) return;
                        console.error('[Web Server] Failed to get chat room messages:', error);
                        socket.emit("chatRecord", [], roomNumber, { error: true, requestId });
                    }
                }, 150);
            }).catch((error) => {
                console.error('[Web Server] Failed to join chat room:', error?.message || error);
                reply({ ok: false });
            });
        });

        socket.on('disconnect', () => {
            // 有人離線了，扣人
            onlineCount = (onlineCount < 0) ? 0 : onlineCount -= 1;
            io.emit("online", onlineCount);
        });
    }

    async function deliver(job, result) {
        const wwwMessage = job.replyTarget?.wwwMessage;
        const text = result?.text || '';
        if (!wwwMessage || !text || !io) return;
        await loadb(io, records, { text: `\n${text}` }, wwwMessage);
    }

    return { connect, ready: socket => socket.emit('chatReady'), deliveries: { chat: deliver } };
}

module.exports = { start };
