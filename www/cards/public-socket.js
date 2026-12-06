'use strict';

const schema = require('../../modules/db/schema');
const { resolveCharacterAction } = require('../../modules/www/character-action-router');
const { safeSocketHandler } = require('../../utils/security');
const { limitRaterChatRoom, limitRaterCardRead } = require('../limits');

function connect(socket) {
    socket.on('getPublicListInfo', safeSocketHandler('getPublicListInfo', async () => {
        // Public list info is read-only, use less restrictive limit
        if (await limitRaterCardRead(socket.handshake.address)) return;
        //回傳 message 給發送訊息的 Client
        let filter = {
            public: true
        }
        let temp = await schema.characterCard.find(filter);
        try {
            socket.emit('getPublicListInfo', {
                temp
            })
        } catch (error) {
            console.error('[Web Server] MongoDB error:', error.name, error.reason)
        }

    }))

    socket.on('publicRolling', safeSocketHandler('publicRolling', async message => {
        if (await limitRaterChatRoom(socket.handshake.address)) return;
        if (!message.item || !message.doc) return;
        const { characterResult: result, rplyVal } = await resolveCharacterAction({
            doc: message.doc,
            item: message.item,
            locale: socket._hktrpgLocale,
            botname: 'WWW',
            replyTarget: {
                botname: 'WWW',
                kind: 'characterAction',
                eventName: 'publicRolling',
                includeCandle: false,
                userid: socket.id,
                socket,
            },
        });

        // 訊息來到後, 會自動跳到analytics.js進行骰組分析
        // 如希望增加修改骰組,只要修改analytics.js的條件式 和ROLL內的骰組檔案即可,然後在HELP.JS 增加說明.
        if (rplyVal?.deferred) return;
        if (!result && rplyVal?.text) return socket.emit('publicRolling', rplyVal.text);
        if (rplyVal && rplyVal.text && result) {
            socket.emit('publicRolling', result.characterReRollName + '：\n' + rplyVal.text)
        }
    }))
}

module.exports = { connect };
