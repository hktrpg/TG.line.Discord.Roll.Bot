'use strict';

const analytics = require('../../modules/analytics');
const parseRouter = require('../../modules/roll-worker/parse-router');
const { i18n } = require('../locale');
const { MESSAGE_SPLITOR, channelKeyword } = require('../dice-input');

const { loadb, emitChatMessage } = require('./broadcast');

function listen(io, records) {
    records.on("new_message", async (message) => {
        try {
            // 廣播訊息到聊天室
            if (message.msg && /^HKTRPG/ig.test(message.name)) {
                return;
            }

            emitChatMessage(io, message.roomNumber, message);
            let rplyVal = {}
            let trigger = '';
            let mainMsg = message.msg.match(MESSAGE_SPLITOR); // 定義輸入字串
            if (mainMsg && mainMsg[0])
                trigger = mainMsg[0].toString().toLowerCase(); // 指定啟動詞在第一個詞&把大階強制轉成細階

            // Same findRollList gate as Line/TG/WA/Plurk: chatter must not hit Worker / parse EXP.
            // Pass a fresh match so findRollList mutation cannot alter mainMsg used below.
            if (!parseRouter.shouldSkipLocalFindRollList('WWW')) {
                const target = await analytics.findRollList(
                    message.msg ? message.msg.match(MESSAGE_SPLITOR) : null
                );
                if (!target) {
                    return;
                }
            }

            const locale = i18n.normalizeLocale(message.locale || i18n.DEFAULT_LOCALE);
            const t = i18n.createTranslator(locale);
            const wwwReplyTarget = {
                botname: 'WWW',
                kind: 'chat',
                userid: message.userid || message.name || message.roomNumber || 'www',
                wwwMessage: {
                    name: message.name,
                    time: message.time,
                    roomNumber: message.roomNumber,
                },
            };

            // 訊息來到後, 會自動跳到analytics.js進行骰組分析
            // 如希望增加修改骰組,只要修改analytics.js的條件式 和ROLL內的骰組檔案即可,然後在HELP.JS 增加說明.
            if (channelKeyword != '' && trigger == channelKeyword.toString().toLowerCase()) {
                rplyVal = await parseRouter.parseInput({
                    inputStr: mainMsg.join(' '),
                    botname: "WWW",
                    userid: wwwReplyTarget.userid,
                    locale,
                    t
                }, { replyTarget: wwwReplyTarget });

            } else {
                if (channelKeyword == '') {
                    rplyVal = await parseRouter.parseInput({
                        inputStr: mainMsg.join(' '),
                        botname: "WWW",
                        userid: wwwReplyTarget.userid,
                        locale,
                        t
                    }, { replyTarget: wwwReplyTarget });
                }
            }
            if (rplyVal?.deferred) return;
            if (rplyVal && rplyVal.text) {
                rplyVal.text = '\n' + rplyVal.text
                await loadb(io, records, rplyVal, message);
            }
        } catch (error) {
            console.error('[Web Server] new_message handler error:', error?.message || error);
            if (error?.stack) {
                console.error(error.stack.split('\n').slice(0, 10).join('\n'));
            }
        }
    });
}

module.exports = { listen };
