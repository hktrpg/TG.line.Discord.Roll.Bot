"use strict";
if (!process.env.DISCORD_CHANNEL_SECRET && process.env.ROLL_WORKER_MODE !== 'true') {
    return;
}
let variables = {};
const oneMinuts = (process.env.DEBUG) ? 1 : 60_000;
const sevenDay = (process.env.DEBUG) ? 1 : 60 * 24 * 7 * 60_000;
const gameName = function (params = {}) {
    return resolveGameName(params, 'export.game_name', '【Discord 頻道輸出工具】');
}
const opt = {
    upsert: true,
    runValidators: true
}
const FUNCTION_LIMIT = (process.env.DEBUG) ? [99, 99, 99, 99, 99, 99, 99, 99] : [1, 20, 40, 40, 40, 99, 99, 99];
/**
 * 因為資源限制，
 * 每個guild 120分鐘可以使用一次,
 * 每個ACC可以一星期一次
 * 
 *  
 * 升級的話, 個人一星期20次
 * 只有一分鐘限制
 * 
 */
const fs = require('fs').promises;
const stream = require('stream');
const { promisify } = require('util');
const pipeline = promisify(stream.pipeline);
const { createWriteStream } = require('fs');
const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const moment = require('moment-timezone');
const { secureRandomString } = require('../utils/secure-id');
const { hasExportHistoryMessages } = require('../modules/roll-worker/export-history');
const {
	getExportDir,
	truncateExportHistoryForDemo,
} = require('../modules/roll-worker/artifacts');
const { encryptExportPayload } = require('../modules/roll-worker/export-crypto');
const { getPool } = require('../modules/db/pool');
const htmlPool = getPool('html');
const schema = require('../modules/db/schema.js');
const VIP = require('../modules/patreon/veryImportantPerson');
const checkTools = require('../modules/chat/check.js');
const { getT, resolveHelp, resolveGameName } = require('../modules/i18n/roll-i18n.js');

/** false when mongoURL unset (schema models not registered) — skip quota writes, still allow prefetched export. */
function hasExportQuotaModels() {
	return Boolean(
		schema.exportUser && typeof schema.exportUser.findOne === 'function'
		&& schema.exportGp && typeof schema.exportGp.findOne === 'function'
	);
}

/**
 * Tell the user export has started. If the global handler already deferReply()'d the
 * slash command, we must editReply (not channel.send / reply) so the callback token stays valid.
 */
async function sendDiscordExportWaitNotice(discordMessage, userid, t) {
    const translate = t || require('../modules/i18n/i18n.js').createTranslator(require('../modules/i18n/i18n.js').DEFAULT_LOCALE);
    const content = translate('export.processing', { userid });
    try {
        if (discordMessage?.deferred && !discordMessage.replied) {
            await discordMessage.editReply({ content });
            return;
        }
        if (discordMessage?.isInteraction && !discordMessage.deferred && !discordMessage.replied) {
            await discordMessage.reply({ content });
            return;
        }
        if (discordMessage?.isInteraction && typeof discordMessage.followUp === 'function') {
            await discordMessage.followUp({ content });
            return;
        }
        if (discordMessage?.channel && typeof discordMessage.channel.send === 'function') {
            await discordMessage.channel.send(content);
        }
    } catch (error) {
        console.error('sendDiscordExportWaitNotice:', error && error.message);
    }
}
const gameType = function () {
    return 'Tool:Export:hktrpg'
}
// Directory for exported Discord logs (HTML/txt), shared with web server
const dir = getExportDir();
const prefixs = function () {
    return [{
        first: /^[.]discord$/i,
        second: null
    }]
}
const getHelpMessage = async function (params = {}) {
    return resolveHelp(params, 'export.help');
};
const initialize = function () {
    return variables;
}

const rollDiceCommand = async function ({
    inputStr,
    mainMsg,
    discordClient,
    discordMessage,
    channelid,
    groupid,
    botname,
    userid,
    userrole,
    exportMeta,
    exportHistoryMeta,
    exportWaitNoticeSent,
    locale,
    t
}) {
    const translate = getT({ locale, t });
    let rply = {
        default: 'on',
        type: 'text',
        text: ''
    };
    const limitMatch = inputStr.match(/--limit\s+(\d+)/);
    const messageLimit = limitMatch ? Number.parseInt(limitMatch[1], 10) : null;
    const { exclusions, filterHistory } = require('../modules/roll-worker/export-exclusions');
    const words = exclusions(inputStr);
    if (!words) {
        rply.text = translate('export.exclusion_usage');
        return rply;
    }
    let C, M;
    let data = "";
    let totalSize = 0;
    let newRawDate = [];
    let newValue = "";
    let limit, checkUser, checkGP;
    let channelName = exportMeta?.channelName
        || (discordMessage && discordMessage.channel ? discordMessage.channel.name || '' : '');
    let date = new Date;
    let seconds = date.getSeconds();
    let minutes = date.getMinutes();
    let hour = date.getHours();
    let tempA = channelid + '_' + hour + minutes + seconds;
    let hasReadPermission, gpLimitTime;
    let update, gpRemainingTime, userRemainingTime;
    let theTime = new Date();
    let demoMode = false;
    // Check if the message is from an interaction
    if (discordMessage && discordMessage.isInteraction) {
        // For slash commands, set this flag to true
        discordMessage.isInteraction = true;
    }
    if (typeof exportMeta?.hasReadPermission === 'boolean') {
        hasReadPermission = exportMeta.hasReadPermission;
    } else if (groupid && discordMessage && discordMessage.channel && discordMessage.guild && discordMessage.guild.members && discordMessage.guild.members.me) {
        hasReadPermission = discordMessage.channel.permissionsFor(discordMessage.guild.members.me).has(PermissionFlagsBits.ReadMessageHistory) || discordMessage.guild.members.me.permissions.has(PermissionFlagsBits.Administrator);
    }

    // eslint-disable-next-line no-unused-vars
    async function replacer(first, second) {
        let users = await discordClient.users.fetch(second);
        if (users && users.username) {
            return '@' + users.username;
        } else {
            return first;
        }
    }

    async function lots_of_messages_getter_HTML(channel, demo, members, messageLimit) {
        const sum_messages = [];
        let last_id;
        let totalSize = 0;

        while (true) {
            const options = {
                limit: 100
            };
            if (last_id) {
                options.before = last_id;
            }
            const messages = await channel.messages.fetch(options);
            totalSize += Math.max(messages.size, 0);

            for (const element of messages.values()) {
                let temp;
                const content = await replaceMentions(element.content, members);
                const embeds = (element.embeds && element.embeds.length > 0) ? element.embeds.map(embed => embed.toJSON()) : [];
                const attachments = (element.attachments && element.attachments.size > 0) ? element.attachments.map(attachment => attachment.toJSON()) : [];

                // Handle replied-to message
                let replyData = null;
                if (element.referenced_message) {
                    const repliedTo = element.referenced_message;
                    const repliedToContent = await replaceMentions(repliedTo.content, members);
                    const repliedToEmbeds = (repliedTo.embeds && repliedTo.embeds.length > 0) ? repliedTo.embeds.map(embed => embed.toJSON()) : [];
                    const repliedToAttachments = (repliedTo.attachments && repliedTo.attachments.size > 0) ? repliedTo.attachments.map(attachment => attachment.toJSON()) : [];
                    replyData = {
                        contact: repliedToContent,
                        userName: repliedTo.author.username,
                        isbot: repliedTo.author.bot,
                        attachments: repliedToAttachments,
                        embeds: repliedToEmbeds
                    };
                }

                if (element.type === 0 || element.type === 19 || element.type === 'DEFAULT' || element.type === 'REPLY') {
                    temp = {
                        timestamp: element.createdTimestamp,
                        contact: content,
                        userName: element.author.username,
                        isbot: element.author.bot,
                        attachments: attachments,
                        embeds: embeds,
                        reply_to: replyData
                    };
                } else if (element.interaction && element.interaction.commandName) {
                    temp = {
                        timestamp: element.createdTimestamp,
                        contact: translate('export.interaction_used', {
                            user: element.interaction.nickname || element.interaction.user.username,
                            command: element.interaction.commandName
                        }),
                        userName: translate('export.system_info'),
                        isbot: true,
                        attachments: attachments,
                        embeds: embeds,
                        reply_to: replyData
                    };
                } else { // Handle other system messages
                     temp = {
                        timestamp: element.createdTimestamp,
                        contact: element.system
                            ? (element.content || translate('export.system_message_type', { type: element.type }))
                            : (element.content || translate('export.message_type', { type: element.type })),
                        userName: element.author ? element.author.username : translate('export.system_message'),
                        isbot: true,
                        attachments: [],
                        embeds: [],
                        reply_to: replyData
                    };
                }
                if (temp)
                    sum_messages.push(temp);
            }

            const lastMessage = messages.last();
            if (!lastMessage) {
                break;
            }
            last_id = lastMessage.id;
            if (messages.size != 100) {
                break;
            }
            if (demo) {
                if (totalSize >= 500) {
                    break;
                }
            }
            if (messageLimit && totalSize >= messageLimit) {
                break;
            }
        }

        return {
            sum_messages: sum_messages,
            totalSize: totalSize
        };
    }
    async function lots_of_messages_getter_TXT(channel, demo, members, messageLimit) {
        const sum_messages = [];
        let last_id;
        let totalSize = 0;

        while (true) {
            const options = {
                limit: 100
            };
            if (last_id) {
                options.before = last_id;
            }
            const messages = await channel.messages.fetch(options);
            totalSize += Math.max(messages.size, 0);

            for (const element of messages.values()) {
                let temp;
                let content = await replaceMentions(element.content, members);

                // Handle replied-to message
                if (element.referenced_message) {
                    const repliedTo = element.referenced_message;
                    const repliedToContent = await replaceMentions(repliedTo.content, members);
                    content = translate('export.reply_quote', {
                        username: repliedTo.author.username,
                        preview: repliedToContent.split('\n')[0]
                    }) + content;
                }

                const processedEmbeds = await Promise.all(
                    (element.embeds && element.embeds.length > 0) ? element.embeds.map(async embed => {
                        if (embed.description) {
                            return await replaceMentions(embed.description, members);
                        }
                        return embed.description;
                    }) : []
                );
                if (element.type === 0 || element.type === 19) {

                    temp = {
                        timestamp: element.createdTimestamp,
                        contact: content,
                        userName: element.author.username,
                        isbot: element.author.bot,
                        attachments: (element.attachments && element.attachments.size > 0) ? element.attachments.map(attachment => attachment.proxyURL) : [],
                        embeds: processedEmbeds
                    };
                } else if (element.interaction && element.interaction.commandName) {
                    temp = {
                        timestamp: element.createdTimestamp,
                        contact: translate('export.interaction_used', {
                            user: element.interaction.nickname || element.interaction.user.username,
                            command: element.interaction.commandName
                        }),
                        userName: translate('export.system_info'),
                        isbot: true,
                        attachments: (element.attachments && element.attachments.size > 0) ? element.attachments.map(attachment => attachment.proxyURL) : [],
                        embeds: processedEmbeds
                    };
                }
                if (temp)
                    sum_messages.push(temp);
            }

            const lastMessage = messages.last();
            if (!lastMessage) {
                break;
            }
            last_id = lastMessage.id;
            if (messages.size != 100) {
                break;
            }
            if (demo) {
                if (totalSize >= 500) {
                    break;
                }
            }
            if (messageLimit && totalSize >= messageLimit) {
                break;
            }
        }

        return {
            sum_messages: sum_messages,
            totalSize: totalSize
        };
    }

    async function replaceMentions(content, members) {
        if (!content) return content;
        const mentionRegex = /<@(.*?)>/ig;
        const matches = content.match(mentionRegex);
        if (!matches) return content;


        const replacements = await Promise.all(matches.map(async (match) => {
            const userId = match.slice(2, -1); // 提取用戶 ID
            try {
                let name = "";
                // 嘗試獲取所有用戶
                const member = members.find(member => member.id === userId); // 嘗試獲取用戶
                if (member) name = member.nickname || member.displayName;
                if (!member) name = await discordClient.users.fetch(userId).then(user => user.username).catch(() => ""); // 嘗試獲取用戶名
                return name ? `@${name}` : match; // 如果用戶存在，返回用戶名
            } catch {
                return match; // 如果出現錯誤，返回原始的 match
            }
        }));

        let replacedContent = content;
        for (const [index, match] of matches.entries()) {
            replacedContent = replacedContent.replace(match, replacements[index]);
        }

        return replacedContent;
    }


    switch (true) {
        case /^help$/i.test(mainMsg[1]):
            rply.text = await getHelpMessage({ locale, t });
            rply.quotes = true;
            return rply;
        case /^html$/i.test(mainMsg[1]): {
            if (process.env.ROLL_WORKER_MODE === 'true' && !discordClient && !hasExportHistoryMessages(exportHistoryMeta)) {
                return { needsLocal: true, moduleName: 'export' };
            }
            if (!channelid || !groupid) {
                rply.text = translate('export.channel_only');
                return rply;
            }
            if (!hasReadPermission) {
                rply.text = translate('export.bot_no_permission');
                return rply;
            }
            if (userrole < 2) {
                rply.text = translate('export.user_no_permission');
                return rply;
            }
            if (botname !== "Discord") {
                rply.text = translate('export.discord_only');
                return rply;
            }
            const canTrackQuota = hasExportQuotaModels();
            let lv = await VIP.viplevelCheckUser(userid, botname);

            let limit = FUNCTION_LIMIT[lv];
            checkUser = canTrackQuota
                ? await schema.exportUser.findOne({ userID: userid })
                : null;
            checkGP = canTrackQuota
                ? await schema.exportGp.findOne({ groupID: groupid })
                : null;
            gpLimitTime = (lv > 0) ? oneMinuts : oneMinuts * 120;
            gpRemainingTime = (checkGP) ? theTime - checkGP.lastActiveAt - gpLimitTime : 1;
            userRemainingTime = (checkUser) ? theTime - checkUser.lastActiveAt - sevenDay : 1;
            if (!hasExportHistoryMessages(exportHistoryMeta)) {
                try {
                    C = await discordClient.channels.fetch(channelid);
                } catch (error) {
                    if (error) {
                        rply.text = translate('export.error', { error });
                        return rply;
                    }
                }
            }
            //<0 = DC 未過
            if (gpRemainingTime < 0) {
                rply.text = translate('export.cooldown_gp', { time: millisToMinutesAndSeconds(gpRemainingTime, translate) });
                return rply;
            }

            if (userRemainingTime < 0 && checkUser && checkUser.times >= limit) {
                rply.text = translate('export.cooldown_user', {
                    limit,
                    time: millisToMinutesAndSeconds(userRemainingTime, translate)
                });
                demoMode = true;
            }
            /**
             * A. 檢查GP 資料, USER 資料 
             * 
             * B. 檢查 GP 5分鐘DC 時間 
             * PASS-> 檢查 
             * 
             * C. USER > 檢查時間
             * 超過一星期 -> 立即進行動作
             * 更新最新使用時間
             * 運行EXPORT
             * 
             * 
             * 檢查
             */
            console.log('USE EXPORT HTML')
            if (canTrackQuota) {
                if (!checkGP) {
                    checkGP = await schema.exportGp.updateOne({
                        groupID: groupid
                    }, {
                        lastActiveAt: new Date()
                    }, opt);
                } else {
                    checkGP.lastActiveAt = theTime;
                    await checkGP.save();
                }
            }


            // Gateway may already have sent wait notice before remoting (L13).
            if (!exportWaitNoticeSent) {
                await sendDiscordExportWaitNotice(discordMessage, userid, translate);
            }
            if (hasExportHistoryMessages(exportHistoryMeta)) {
                M = truncateExportHistoryForDemo(exportHistoryMeta, demoMode);
            } else {
                const members = discordMessage && discordMessage.guild && discordMessage.guild.members ?
                    discordMessage.guild.members.cache.map(member => member) : [];
                M = await lots_of_messages_getter_HTML(C, demoMode, members, messageLimit);
            }
            const originalCount = M?.sum_messages?.length;
            M = filterHistory(M, words);
            if (originalCount > 0 && M.sum_messages.length === 0) {
                rply.text = translate('export.excluded_all');
                return rply;
            }
            if (!M || !M.sum_messages || M.sum_messages.length === 0) {
                rply.text = translate('export.read_failed');
                return rply;
            }
            if (canTrackQuota) {
                if (!checkUser) {
                    checkUser = await schema.exportUser.updateOne({
                        userID: userid
                    }, {
                        lastActiveAt: new Date(),
                        times: 1
                    }, opt);
                } else {
                    if (userRemainingTime && userRemainingTime > 0) {
                        update = {
                            times: 1,
                            lastActiveAt: new Date()
                        }
                    } else {
                        if (!demoMode)
                            update = {
                                $inc: {
                                    times: 1
                                }
                            }
                    }
                    if (update)
                        await schema.exportUser.updateOne({
                            userID: userid
                        }, update, opt);
                }
            }
            totalSize = M.totalSize;
            newRawDate = M.sum_messages;

            try {
                await fs.access(dir)
            } catch (error) {
                if (error && error.code === 'ENOENT')
                    await fs.mkdir(dir);
            }
            data = await fs.readFile(__dirname + '/../views/discordlog-new.html', 'utf8')
            // 在 rollDiceCommand 中使用
            let key = secureRandomString(16);
            let randomLink = secureRandomString(7);
            let encryptedData = encryptExportPayload(newRawDate, key);
            // discordlog-new.html reads encrypted payload from window.aesData.
            const escapedEncryptedData = JSON.stringify(encryptedData);
            newValue = data
                .replace(
                    /<body>/i,
                    `<body>\n  <script>window.aesData = ${escapedEncryptedData};</script>`
                )
                .replaceAll(
                    'Discord 聊天記錄分析（New）',
                    translate('export.html_title_channel', { channelName })
                );
            let tempB = key;
            const writeStream = createWriteStream(dir + channelid + '_' + hour + minutes + seconds + '_' + randomLink + '.html');
            const contentStream = new stream.Readable();
            contentStream._read = () => {};
            contentStream.push(newValue);
            // eslint-disable-next-line unicorn/prefer-single-call
            contentStream.push(null);

            await htmlPool.run(() => pipeline(
                contentStream,
                writeStream
            ));

            rply.discordExportHtml = [
                tempA + '_' + randomLink,
                tempB
            ]
            rply.text += translate('export.success_dm', {
                channel: channelName || 'channel',
                count: totalSize
            });
            return rply;
        }
        case /^txt$/i.test(mainMsg[1]): {
            if (process.env.ROLL_WORKER_MODE === 'true' && !discordClient && !hasExportHistoryMessages(exportHistoryMeta)) {
                return { needsLocal: true, moduleName: 'export' };
            }
            rply.text = checkTools.permissionErrMsg({ locale,
                flag: checkTools.flag.ChkBot,
                gid: groupid,
                role: userrole,
                name: botname
            });
            if (rply.text) {
                return rply;
            }

            if (!hasReadPermission) {
                rply.text = translate('export.bot_no_permission');
                return rply;
            }

            const canTrackQuota = hasExportQuotaModels();
            let lv = await VIP.viplevelCheckUser(userid, botname);
            let gpLv = await VIP.viplevelCheckGroup(groupid, botname);
            lv = Math.max(gpLv, lv);
            limit = FUNCTION_LIMIT[lv];
            checkUser = canTrackQuota
                ? await schema.exportUser.findOne({
                    userID: userid
                }).catch(error => console.error('export #372 mongoDB error:', error.name, error.reason))
                : null;
            checkGP = canTrackQuota
                ? await schema.exportGp.findOne({
                    groupID: groupid
                }).catch(error => console.error('export #375 mongoDB error:', error.name, error.reason))
                : null;
            gpLimitTime = (lv > 0) ? oneMinuts : oneMinuts * 120;
            gpRemainingTime = (checkGP) ? theTime - checkGP.lastActiveAt - gpLimitTime : 1;
            userRemainingTime = (checkUser) ? theTime - checkUser.lastActiveAt - sevenDay : 1;
            if (!hasExportHistoryMessages(exportHistoryMeta)) {
                try {
                    C = await discordClient.channels.fetch(channelid);
                } catch (error) {
                    if (error) {
                        rply.text = translate('export.error', { error });
                        return rply;
                    }
                }
            }
            //<0 = DC 未過
            if (gpRemainingTime < 0) {
                rply.text = translate('export.cooldown_gp', { time: millisToMinutesAndSeconds(gpRemainingTime, translate) });
                return rply;
            }

            if (userRemainingTime < 0 && checkUser && checkUser.times >= limit) {
                rply.text = translate('export.cooldown_user', {
                    limit,
                    time: millisToMinutesAndSeconds(userRemainingTime, translate)
                });
                demoMode = true;
            }

            if (canTrackQuota) {
                if (!checkGP) {
                    checkGP = await schema.exportGp.updateOne({
                        groupID: groupid
                    }, {
                        lastActiveAt: new Date()
                    }, opt).catch(error => console.error('export #408 mongoDB error:', error.name, error.reason));
                } else {
                    checkGP.lastActiveAt = theTime;
                    await checkGP.save();
                }
            }

            console.log('USE EXPORT TXT')
            if (!exportWaitNoticeSent) {
                await sendDiscordExportWaitNotice(discordMessage, userid, translate);
            }
            if (hasExportHistoryMessages(exportHistoryMeta)) {
                // Prefetch may use HTML-shaped embeds/attachments; normalize for TXT join().
                const limited = truncateExportHistoryForDemo(exportHistoryMeta, demoMode);
                M = {
                    totalSize: limited.totalSize ?? limited.sum_messages.length,
                    sum_messages: limited.sum_messages.map((msg) => ({
                        ...msg,
                        embeds: (msg.embeds || []).map((e) => (typeof e === 'string'
                            ? e
                            : (e?.description || e?.title || JSON.stringify(e)))),
                        attachments: (msg.attachments || []).map((a) => (typeof a === 'string'
                            ? a
                            : (a?.proxyURL || a?.url || ''))),
                    })),
                };
            } else {
                const members = discordMessage && discordMessage.guild && discordMessage.guild.members ?
                    discordMessage.guild.members.cache.map(member => member) : [];
                M = await lots_of_messages_getter_TXT(C, demoMode, members, messageLimit);
            }
            const originalCount = M?.sum_messages?.length;
            M = filterHistory(M, words);
            if (originalCount > 0 && M.sum_messages.length === 0) {
                rply.text = translate('export.excluded_all');
                return rply;
            }
            if (!M || !M.sum_messages || M.sum_messages.length === 0) {
                rply.text = translate('export.read_failed');
                return rply;
            }
            if (canTrackQuota) {
                if (!checkUser) {
                    checkUser = await schema.exportUser.updateOne({
                        userID: userid
                    }, {
                        lastActiveAt: new Date(),
                        times: 1
                    }, opt).catch(error => console.error('export #428 mongoDB error:', error.name, error.reason));
                } else {
                    if (userRemainingTime && userRemainingTime > 0) {
                        update = {
                            times: 1,
                            lastActiveAt: new Date()
                        }
                    } else {
                        if (!demoMode)
                            update = {
                                $inc: {
                                    times: 1
                                }
                            }
                    }
                    if (update)
                        await schema.exportUser.updateOne({
                            userID: userid
                        }, update, opt).catch(error => console.error('export #446 mongoDB error:', error.name, error.reason));
                }
            }
            totalSize = M.totalSize;
            M = M.sum_messages;
            M.sort(function (b, a) {
                return a.timestamp - b.timestamp;
            });
            let withouttime = (/-withouttime/i).test(inputStr);
            const writeStream = createWriteStream(dir + channelid + '_' + hour + minutes + seconds + '.txt');
            const contentStream = new stream.Readable();
            contentStream._read = () => {};

            for (let index = M.length - 1; index >= 0; index--) {
                let line = '';
                if (withouttime) {
                    if (M[index].isbot) {
                        line += '(🤖)';
                    }
                    line += M[index].userName + '\t\n';
                    line += M[index].contact;
                    line += '\n\n';
                } else {
                    let time = M[index].timestamp.toString().slice(0, -3);
                    const dateObj = moment
                        .unix(time)
                        .tz('Asia/Taipei')
                        .format('YYYY-MM-DD HH:mm:ss');
                    if (M[index].isbot) {
                        line += '(🤖)';
                    }
                    line += M[index].userName + '\t' + dateObj + '\n';
                    line += (M[index].contact) ? (M[index].contact) + '\n' : '';
                    line += (M[index].embeds.length > 0) ? `${M[index].embeds.join('\n')}` : '';
                    line += (M[index].attachments.length > 0) ? `${M[index].attachments.join('\n')}` : '';
                    line += '\n';
                }
                contentStream.push(line);
            }
            contentStream.push(null);

            await htmlPool.run(() => pipeline(
                contentStream,
                writeStream
            ));

            rply.discordExport = channelid + '_' + hour + minutes + seconds;
            rply.text += translate('export.success_dm', {
                channel: channelName || 'channel',
                count: totalSize
            });
            console.log('EXPORT TXT DONE')
            return rply;
        }
        default:
            break;
    }
}






const millisToMinutesAndSeconds = (millis, translate) => {
    const t = translate || require('../modules/i18n/i18n.js').createTranslator(require('../modules/i18n/i18n.js').DEFAULT_LOCALE);
    // Only negate if the value is negative (user is still in cooldown)
    if (millis < 0) {
        millis = millis * -1;
    }
    let days = Math.floor(millis / (24 * 60 * 60 * 1000));
    let hours = Math.floor((millis % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
    let minutes = Math.floor((millis % (60 * 60 * 1000)) / 60_000);
    let seconds = ((millis % 60_000) / 1000).toFixed(0);

    let result = '';
    if (days > 0) {
        result += t('export.time_days', { n: days });
    }
    if (hours > 0 || days > 0) {
        result += t('export.time_hours', { n: hours });
    }
    const sec = `${(seconds < 10 ? "0" : "")}${seconds}`;
    result += t('export.time_min_sec', { minutes, seconds: sec });

    return result;
}

const discordCommand = [
    {
        data: new SlashCommandBuilder()
            .setName('export')
            .setDescription('【聊天紀錄匯出系統】匯出Discord頻道聊天紀錄')
            .addStringOption(option =>
                option.setName('format')
                    .setDescription('匯出格式')
                    .setRequired(true)
                    .addChoices(
                        { name: 'HTML格式(含資料分析)', value: 'html' },
                        { name: 'TXT格式(含時間戳記)', value: 'txt' },
                        { name: 'TXT格式(不含時間戳記)', value: 'txt -withouttime' }
                    ))
            .addStringOption(option => option.setName('exclude')
                .setDescription('排除包含關鍵字的訊息，以 | 分隔，最多十個'))
            .addIntegerOption(option =>
                option.setName('limit')
                .setDescription('要匯出的最新訊息數量(預設為全部)')
                .setRequired(false)),
        async execute(interaction) {
            const format = interaction.options.getString('format');
            const messageLimit = interaction.options.getInteger('limit');
            let commandStr = `.discord ${format}`;
            if (messageLimit) {
                commandStr += ` --limit ${messageLimit}`;
            }
            const exclude = interaction.options.getString('exclude');
            if (exclude) commandStr += ' --exclude ' + exclude;
            // Instead of returning a command string, we'll use the interaction object
            // and make sure to store it in discordMessage for later use
            return {
                inputStr: commandStr,
                discordMessage: interaction,
                isInteraction: true
            };
        }
    }
];

module.exports = {
    rollDiceCommand: rollDiceCommand,
    initialize: initialize,
    getHelpMessage: getHelpMessage,
    prefixs: prefixs,
    gameType: gameType,
    gameName: gameName,
    discordCommand,
    sendDiscordExportWaitNotice,
};
