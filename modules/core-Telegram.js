"use strict";
if (!process.env.TELEGRAM_CHANNEL_SECRET) {
    return;
}
const { Bot, GrammyError, HttpError } = require('grammy');
const WebSocket = require('ws');
const candle = require('../modules/misc/candleDays.js');
const agenda = require('../modules/runtime/schedule')
const { observeSocketProblems } = require('./runtime/problem-debug');
const rollText = require('./chat/getRoll').rollText;
exports.analytics = require('./analytics');
const parseRouter = require('./roll-worker/parse-router');
const deferQueue = require('./roll-worker/defer-queue');
const darkRolling = require('./roll-worker/dark-rolling');
const { handleSocialVideo } = require('./chat/social-video');
const { createTelegramVideoRequest } = require('./chat/telegram-social-video');

deferQueue.registerDeliverer('Telegram', async (job, result) => {
	const text = result?.text || '';
	const levelUp = result?.LevelUp || '';
	const chatId = job.replyTarget?.chatId || job.params?.groupid || job.userid;
	if (!chatId) return;
	if (job.replyTarget?.privatemsg && !result?._deferDropped) {
		return sendPrivateRoll({
			target: job.replyTarget, groupid: job.params?.groupid, displayname: job.params?.displayname,
			t: i18n.createTranslator(job.params?.locale), text, recheckGms: true, progress: job.privateDelivery ||= new Map(),
			levelUp: levelUp && `@${job.params?.displayname || ''}${result.statue ? ' ' + result.statue : ''}\n\t\t${levelUp}`,
		});
	}
	const parts = [];
	const topic = job.replyTarget?.threadId ? { message_thread_id: job.replyTarget.threadId } : undefined;
	if (levelUp) {
		const display = job.params?.displayname || '';
		const statue = result?.statue ? ` ${result.statue}` : '';
		parts.push(...telegramTextChunks(`@${display}${statue}\n\t\t${levelUp}`).map(chunk => ({ chunk, opts: topic })));
	}
	const opts = job.replyTarget?.messageId
		? { ...topic, reply_parameters: { message_id: job.replyTarget.messageId, allow_sending_without_reply: true } }
		: topic;
	if (text) parts.push(...telegramTextChunks(text).map(chunk => ({ chunk, opts })));
	const progress = result._deferDropped ? {} : job;
	await sendTelegramParts(chatId, parts, progress);
});
const SIX_MONTH = 30 * 24 * 60 * 60 * 1000 * 6;
const TGclient = new Bot(process.env.TELEGRAM_CHANNEL_SECRET);
const newMessage = require('./chat/message');
const i18n = require('./i18n/i18n.js');
const channelKeyword = process.env.TELEGRAM_CHANNEL_KEYWORD || '';
const MESSAGE_SPLITOR = (/\S+/ig);

let robotName = ""


const EXPUP = require('./chat/level').EXPUP || function () { };
const courtMessage = require('./chat/logs').courtMessage || function () { };

TGclient.on('message:text', (ctx) => {
    if (ctx.from?.is_bot) return;

    const videoRequest = createTelegramVideoRequest(ctx);
    if (videoRequest) {
        void handleSocialVideo(videoRequest).catch(error => {
            console.error('[Social video] Telegram request failed unexpectedly', error?.name);
        });
    }

    (async () => {
        let inputStr = ctx.message.text;
        let trigger = "",
            mainMsg = "",
            userid = "";
        // robotName is set in TGclient.start onStart; fallback only if a message arrives before onStart completes.
        if (!robotName) {
            try {
                const botInfo = await TGclient.api.getMe();
                robotName = botInfo.username;
            } catch (error) {
                console.error('[Telegram] getMe failed:', error.message);
            }
        }
        if (ctx.from.id) userid = ctx.from.id;
        const options = {};
        if (ctx.message.is_topic_message) {
            options.message_thread_id = ctx.message.message_thread_id;
        }
        if (inputStr) {
            if (robotName && /^[/]/.test(inputStr))
                inputStr = inputStr
                    .replace(new RegExp('@' + robotName + '$', 'i'), '')
                    .replace(new RegExp('^/', 'i'), '');
            mainMsg = inputStr.match(MESSAGE_SPLITOR); // Define input string
        }
        if (mainMsg && mainMsg[0]) {
            trigger = mainMsg[0].toString().toLowerCase();
        }
        // Specify trigger word in first position & force major level to minor level
        let groupid = ((ctx.chat.type === 'group' || ctx.chat.type === 'supergroup') && userid && ctx.chat.id) ? ctx.chat.id : '';
        let privatemsg = 0;

        (function privateMsg() {
            if (/^dr$/i.test(trigger) && mainMsg && mainMsg[1]) {
                privatemsg = 1;
                inputStr = inputStr.replace(/^dr\s+/i, '');
            }
            if (/^ddr$/i.test(trigger) && mainMsg && mainMsg[1]) {
                privatemsg = 2;
                inputStr = inputStr.replace(/^ddr\s+/i, '');
            }
            if (/^dddr$/i.test(trigger) && mainMsg && mainMsg[1]) {
                privatemsg = 3;
                inputStr = inputStr.replace(/^dddr\s+/i, '');
            }
        })();

        let target = true;
        if (!parseRouter.shouldSkipLocalFindRollList('Telegram')) {
            target = await exports.analytics.findRollList(inputStr.match(MESSAGE_SPLITOR));
            if (!target) {
                await nonDice(ctx);
                return;
            }
        }

        let displayname = '',
            membercount = 0,
            titleName = (ctx.chat && ctx.chat.title) ? ctx.chat.title : '';
        let tgDisplayname = (ctx.from.first_name) ? ctx.from.first_name : '';
        // Get private roll data, GM position
        if (ctx.from.username) displayname = ctx.from.username;
        // Is it my own .ME message
        // TRUE means normal
        let displaynamecheck = true;
        let userrole = 1;
        // Channel member count
        if (ctx.chat && ctx.chat.id) {
            membercount = await TGclient.api.getChatMemberCount(ctx.chat.id).catch(() => {
                return 0;
            });
        }
        //285083923223
        //userrole = 3

        if (ctx.chat.type === 'group' || ctx.chat.type === 'supergroup') {
            (await isAdmin(groupid, userid)) ? userrole = 3 : null;
        }
        const locale = await i18n.resolveLocale({ groupid, userid, botname: 'Telegram' });
        const t = i18n.createTranslator(locale);
        let rplyVal = {};
        let didParse = false;

        // After message arrives, automatically jump to analytics.js for dice group analysis
        // If you want to add or modify dice groups, just modify the conditions in analytics.js and the dice group files in ROLL, then add explanations in HELP.JS.
        const groupGms = privatemsg > 1 ? await darkRolling.getCurrentGroupGms(groupid) : undefined;
        const theaterTopic = /(?:^|\s)\.admin\s+theater\b/i.test(inputStr) ? options.message_thread_id || "" : "";
        const tgReplyTarget = {
            botname: 'Telegram',
            chatId: groupid || ctx.chat?.id || userid,
            threadId: options.message_thread_id,
            privatemsg,
            telegramGms: groupGms?.map(({ userid, displayname, diyName }) => ({ userid, displayname, diyName })),
            messageId: ctx.message?.message_id || null,
            userid,
        };
        if (channelKeyword != '' && trigger == channelKeyword.toString().toLowerCase()) {
            mainMsg.shift();
            rplyVal = await parseRouter.parseInput({
                inputStr: inputStr,
                groupid: groupid,
                userid: userid,
                userrole: userrole,
                botname: "Telegram",
                displayname: displayname,
                channelid: theaterTopic,
                membercount: membercount,
                titleName: titleName,
                tgDisplayname: tgDisplayname,
                locale,
                t
            }, { replyTarget: tgReplyTarget });
            didParse = true;
        } else {
            if (channelKeyword == '') {
                rplyVal = await parseRouter.parseInput({
                    inputStr: inputStr,
                    groupid: groupid,
                    userid: userid,
                    userrole: userrole,
                    botname: "Telegram",
                    displayname: displayname,
                    channelid: theaterTopic,
                    membercount: membercount,
                    titleName: titleName,
                    tgDisplayname: tgDisplayname,
                    locale,
                    t
                }, { replyTarget: tgReplyTarget });
                didParse = true;
            }
        }

        if (rplyVal?.deferred) return;

        if (rplyVal.sendNews) sendNewstoAll(rplyVal);
        // Handle .me messages
        if (rplyVal.myspeck) {
            return await __sendMeMessage({ ctx, rplyVal, userid });
        }
        if (!rplyVal.text && !rplyVal.LevelUp) {
            // parseInput already runs EXPUP — only nonDice when keyword gate skipped parse.
            if (!didParse) {
                await nonDice(ctx);
            }
            return;
        }
        if (process.env.mongoURL && rplyVal.text && await newMessage.newUserChecker(userid, "Telegram")) {
            // Send welcome message in the same chat instead of trying to DM the user
            // Telegram bots cannot initiate conversations with users, so we send welcome in context
            try {
                const welcomeMessage = await newMessage.firstTimeMessage({
                    userid,
                    groupid,
                    botname: 'Telegram',
                    locale
                });
                if (welcomeMessage) {
                    const welcomePayload = {
                        chat_id: groupid || ctx.chat.id,
                        text: welcomeMessage,
                        parse_mode: 'Markdown'
                    };
                    if (ctx.message.is_topic_message) {
                        welcomePayload.message_thread_id = ctx.message.message_thread_id;
                    }
                    await TGclient.api.sendMessage(welcomePayload.chat_id, welcomePayload.text, {
                        message_thread_id: welcomePayload.message_thread_id,
                        parse_mode: welcomePayload.parse_mode
                    }).catch((error) => {
                        // If Markdown fails, try without formatting
                        if (error.message.includes('parse')) {
                            return TGclient.api.sendMessage(welcomePayload.chat_id, welcomeMessage, {
                                message_thread_id: welcomePayload.message_thread_id
                            });
                        }
                        throw error;
                    });
                }
            } catch (error) {
                console.error("Telegram welcome message error:", error.message);
                // Don't throw - continue with normal message processing
            }
        }

        // LevelUp function
        if (groupid && rplyVal && rplyVal.LevelUp) {
            let text = `@${displayname}${(rplyVal.statue) ? ' ' + rplyVal.statue : ''}${(candle.checker(userid)) ? ' ' + candle.checker(userid) : ''}\n\t\t${rplyVal.LevelUp}`
            await SendToId(groupid, text, options);

        }

        if (!rplyVal.text) {
            return;
        }
        if (privatemsg) {
            return sendPrivateRoll({ target: tgReplyTarget, groupid, displayname, t, text: rplyVal.text });
        }
        if (displaynamecheck && displayname) {
            displayname = "@" + ctx.from.username + (rplyVal.statue ? ' ' + rplyVal.statue : '') + (candle.checker(userid) ? ' ' + candle.checker(userid) : '') + "\n";
            rplyVal.text = displayname + rplyVal.text;
        }
        SendToId(groupid || userid, rplyVal.text, options);
    })().catch(error => console.error(`Error in message handler for ${ctx.update.update_id}:`, error));
})

// Keep surrogate pairs together and send one Telegram request at a time.
function telegramTextChunks(text) {
    return String(text ?? '').match(/[\s\S]{1,2000}/gu) || [];
}

async function sendTelegramParts(chatId, parts, progress = {}) {
    for (let i = progress.sentParts || 0; i < parts.length; i++) {
        await TGclient.api.sendMessage(chatId, parts[i].chunk, parts[i].opts);
        progress.sentParts = i + 1;
    }
}

async function sendPrivateRoll({ target, groupid, displayname, t, text, levelUp, recheckGms = false, progress = new Map() }) {
    const mode = target.privatemsg;
    let currentGmIds;
    if (recheckGms && mode > 1) {
        const currentGms = await darkRolling.getCurrentGroupGms(groupid);
        currentGmIds = new Set(currentGms.map(gm => String(gm.userid)));
    }
    const gms = (target.telegramGms || []).filter(gm => /^[1-9]\d*$/.test(String(gm.userid))
        && (!currentGmIds || currentGmIds.has(String(gm.userid))));
    const recipients = new Set(mode > 1 ? gms.map(gm => String(gm.userid)) : []);
    if ((mode === 1 || mode === 2) && /^[1-9]\d*$/.test(String(target.userid))) recipients.add(String(target.userid));
    const sends = [];
    function send(id, messages, opts) {
        if (!progress.has(id)) progress.set(id, {});
        const parts = messages.flatMap(message => telegramTextChunks(message).map(chunk => ({ chunk, opts })));
        sends.push(sendTelegramParts(id, parts, progress.get(id)));
    }
    if (groupid) {
        const notices = levelUp ? [levelUp] : [];
        if (text) {
            const keys = [null, 'dr_self_with_name', 'ddr_in_progress_self_with_name', 'dddr_in_progress_with_name'];
            if (!keys[mode]) throw new Error('Unknown private roll mode');
            const targets = gms.map(gm => gm.diyName || '@' + gm.displayname).join(', ');
            notices.push(t('platform.dark_roll.' + keys[mode], { displayname, targets }));
        }
        send(groupid, notices, target.threadId ? { message_thread_id: target.threadId } : undefined);
    }
    if (text) {
        const dm = t('platform.dark_roll.dm_prefix', { displayname }) + text;
        for (const id of recipients) send(id, [dm]);
    }
    const results = await Promise.allSettled(sends);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
}

function SendToId(chatId, text, opts) {
    const parts = telegramTextChunks(text).map(chunk => ({ chunk, opts }));
    return sendTelegramParts(chatId, parts).catch(error => console.error('Telegram SendToId error:', error.message));
}

const RECONNECT_INTERVAL = 1 * 1000 * 60;
let ws;

// eslint-disable-next-line no-unused-vars
const connect = function () {
    const wsHost = process.env.WWW_WS_HOST || '127.0.0.1';
    const wsPort = process.env.WWW_WS_PORT || '53589';
    const wsUrl = `ws://${wsHost}:${wsPort}`;
    ws = new WebSocket(wsUrl);
    observeSocketProblems(ws, { role: 'telegram', source: 'core-www-relay', url: wsUrl });
    ws.on('open', function open() {
        console.log('[Telegram] connected To core-www from Telegram!')
        ws.send('connected To core-www from Telegram!');
    });
    ws.on('message', function incoming(data) {
        let object = JSON.parse(data);
        if (object.botname == 'Telegram') {
            if (!object.text) return;
            console.log('[Telegram] Telegram have message')
            TGclient.api.sendMessage(object.target.id, object.text).catch((error) => {
                console.error("[Telegram] sendMessage error:", error.message);
            });
            return;
        }
        if (object.botname == 'Line') {
            if (!object.text) return;
            console.log('[Telegram] Line have message')
            process.emit('Line', object.message);
            return;
        }

    });
    ws.on('error', (error) => {
        console.error('[Telegram] Socket error', error);
    });

    ws.on('close', function () {
        console.log('[Telegram] Telegram socket close');
        setTimeout(connect, RECONNECT_INTERVAL);
    });
};

//if (process.env.BROADCAST) connect();
async function nonDice(ctx) {
    try {
        await courtMessage({ result: "", botname: "Telegram", inputStr: "" })
        if ((ctx.chat.type === 'group' || ctx.chat.type === 'supergroup') && ctx.from.id && ctx.chat.id) {
            let groupid = (ctx.chat.id) ? ctx.chat.id.toString() : '',
                userid = (ctx.from.id) ? ctx.from.id.toString() : '',
                displayname = (ctx.from.username) ? ctx.from.username.toString() : '',
                membercount = null;
            let tgDisplayname = (ctx.from.first_name) ? ctx.from.first_name : '';
            if (ctx.chat && ctx.chat.id) {
                membercount = await TGclient.api.getChatMemberCount(ctx.chat.id).catch(() => {
                    return 0;
                });

            }
            const locale = await i18n.resolveLocale({ groupid, userid, botname: 'Telegram' });
            let LevelUp = await EXPUP(groupid, userid, displayname, "", membercount, tgDisplayname, null, locale);
            if (groupid && LevelUp && LevelUp.text) {
                SendToId(groupid, `@${displayname}  ${(LevelUp && LevelUp.statue) ? LevelUp.statue : ''}\n${LevelUp.text}`);
            }
        }
        return null;
    } catch (error) {
        console.error('tg 287 nonDice error:', (error && (error.message || error.name)));
    }
}


TGclient.on('message:new_chat_members', async (ctx) => {
    const botInfo = await TGclient.api.getMe().catch(() => null);
    const botUsername = robotName || botInfo?.username;
    if (botUsername && ctx.message.new_chat_member.username == botUsername) {
        console.log("[Telegram] Telegram joined");
        const groupid = ctx.chat?.id ? String(ctx.chat.id) : '';
        SendToId(ctx.chat.id, await newMessage.joinMessage({ groupid, botname: 'Telegram' }));
    }
});

TGclient.on('message:group_chat_created', async (ctx) => {
    const groupid = ctx.chat?.id ? String(ctx.chat.id) : '';
    SendToId(ctx.chat.id, await newMessage.joinMessage({ groupid, botname: 'Telegram' }));
});
TGclient.on('message:supergroup_chat_created', async (ctx) => {
    const groupid = ctx.chat?.id ? String(ctx.chat.id) : '';
    SendToId(ctx.chat.id, await newMessage.joinMessage({ groupid, botname: 'Telegram' }));
});


TGclient.on('message:audio', async (ctx) => {
    if (ctx.from?.is_bot) return;
    await nonDice(ctx);
    return null;
});
TGclient.on('message:document', async (ctx) => {
    if (ctx.from?.is_bot) return;
    await nonDice(ctx);
    return null;
})
TGclient.on('message:photo', async (ctx) => {
    if (ctx.from?.is_bot) return;
    await nonDice(ctx);
    return null;
})
TGclient.on('message:sticker', async (ctx) => {
    if (ctx.from?.is_bot) return;
    await nonDice(ctx);
    return null;
})
TGclient.on('message:video', async (ctx) => {
    if (ctx.from?.is_bot) return;
    await nonDice(ctx);
    return null;
})
TGclient.on('message:voice', async (ctx) => {
    if (ctx.from?.is_bot) return;
    await nonDice(ctx);
    return null;
})
TGclient.on('channel_post', async (ctx) => {
    if (ctx.from?.is_bot) return;
    await nonDice(ctx);
    return null;
})


if (agenda && agenda.agenda) {
    agenda.agenda.define("scheduleAtMessageTelegram", async (job) => {
        //指定時間一次
        let data = job.attrs.data;
        const locale = await i18n.resolveLocale({
            groupid: data.groupid || '',
            userid: data.userid || '',
            botname: 'Telegram',
        });
        let text = await rollText(data.replyText, {
            botname: 'Telegram',
            groupid: data.groupid,
            userid: data.userid,
            channelid: data.channelid,
            locale,
        });
        //SendToReply(ctx, text)
        SendToId(
            data.groupid, text
        )
        try {
            await job.remove();
        } catch (error) {
            console.error("TG Error removing job from collection:scheduleAtMessageTelegram", error);
        }

    });
    agenda.agenda.define("scheduleCronMessageTelegram", async (job) => {
        //指定時間
        let data = job.attrs.data;
        const locale = await i18n.resolveLocale({
            groupid: data.groupid || '',
            userid: data.userid || '',
            botname: 'Telegram',
        });
        let text = await rollText(data.replyText, {
            botname: 'Telegram',
            groupid: data.groupid,
            userid: data.userid,
            channelid: data.channelid,
            locale,
        });
        //SendToReply(ctx, text)
        SendToId(
            data.groupid, text
        )
        try {
            if ((new Date(Date.now()) - data.createAt) >= SIX_MONTH) {
                await job.remove();
                SendToId(
                    data.groupid, i18n.createTranslator(locale)('platform.schedule.six_month_remove')
                )
            }
        } catch (error) {
            console.error("Error removing job from collection:scheduleCronMessageTelegram", error);
        }

    });


}


async function isAdmin(gpId, chatid) {
    let member = await TGclient.api.getChatMember(gpId, chatid).catch(() => { });
    if (member?.status === "creator") return true
    if (member?.status === "administrator") return true
    return false;
}

function sendNewstoAll(rply) {
    for (let index = 0; index < rply.target.length; index++) {
        SendToId(rply.target[index].userID, rply.sendNews);
    }
}

TGclient.catch((error) => {
    const ctx = error.ctx;
    console.error(`Error while handling update ${ctx.update.update_id}:`);
    const e = error.error;
    if (e instanceof GrammyError) {
        console.error("Error in request:", e.description);
    } else if (e instanceof HttpError) {
        console.error("Could not contact Telegram:", e);
    } else {
        console.error("Unknown error:", e);
    }
});


async function __sendMeMessage({ ctx, rplyVal, }) {
    SendToId(ctx.chat.id || ctx.from.id, rplyVal.myspeck.content);
    return;
}

if (process.env.THEATER_CHANNELS_ENABLED === 'true') require('./theater/delivery').startDelivery('Telegram');
TGclient.start({
    onStart: (botInfo) => {
        robotName = botInfo.username || '';
        console.log(`[Telegram] Bot started as ${botInfo.username}`);
    },
    onError: (error) => {
        console.error(`[Telegram] Bot error: ${error.message}`);
    }
});
