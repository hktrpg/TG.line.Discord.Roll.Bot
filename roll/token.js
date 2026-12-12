"use strict";

const initialize = function () {
    // Load on Discord gateway or Roll Worker (avatarUrl prefetch / needsLocal).
    if (!process.env.DISCORD_CHANNEL_SECRET && process.env.ROLL_WORKER_MODE !== 'true') {
        return;
    }
    return variables;
}

const variables = {};
const fs = require('fs');
const path = require('path');
const jimp = require('jimp');
const sharp = require('sharp');
const { SlashCommandBuilder } = require('discord.js');
const GeoPattern = require('geopattern');
const { imgbox } = require("imgbox");
const { getPool } = require('../modules/db/pool');
const { getT, getInteractionT, resolveHelp, resolveGameName } = require('../modules/i18n/roll-i18n.js');
const imagePool = getPool('image');
const { getTempFilePath } = require('../modules/roll-worker/artifacts');

const gameName = function (params = {}) {
    return resolveGameName(params, 'token.game_name', '【製作Token】.token .token2 .token3 .tokenupload');
}

const gameType = function () {
    return 'Tool:Token:hktrpg'
}
const prefixs = function () {
    return [{
        first: /^\.token$|^\.token2$|^\.token3$|^\.tokenupload$/i,
        second: null
    }]
}
const getHelpMessage = function (params = {}) {
    return resolveHelp(params, 'token.help');
}

function failWithHelp(translate, params = {}) {
    return translate('token.make_fail_with_help', { help: getHelpMessage(params) });
}

function noReplyImageWithHelp(translate, params = {}) {
    return translate('token.no_reply_image_with_help', { help: getHelpMessage(params) });
}

const rollDiceCommand = async function ({
    inputStr,
    mainMsg,
    botname,
    discordClient,
    discordMessage,
    displaynameDiscord,
    avatarUrl,
    locale,
    t
}) {
    const translate = getT({ locale, t });
    const i18nParams = { locale, t };
    let rply = {
        default: 'on',
        type: 'text',
        text: ''
    };

    if (botname !== 'Discord') {
        rply.text = translate('token.discord_only');
        return rply;
    }

    switch (true) {
        case /^help$/i.test(mainMsg[1]): {
            rply.text = getHelpMessage(i18nParams);
            rply.quotes = true;
            return rply;
        }
        default:
            break;
    }

    // Making / upload needs an image URL. Gateway should prefetch avatarUrl for remote worker.
    if (process.env.ROLL_WORKER_MODE === 'true' && !avatarUrl && !discordMessage) {
        return { needsLocal: true, moduleName: 'token' };
    }

    switch (true) {
        case /^\.tokenupload$/.test(mainMsg[0]): {
            return await uploadImage(discordMessage, discordClient, translate, avatarUrl);
        }
        case /^\.token2$/.test(mainMsg[0]): {
            return await circleTokernMaker(discordMessage, inputStr, mainMsg, discordClient, translate, i18nParams, avatarUrl);
        }
        case /^\.token3$/.test(mainMsg[0]): {
            return await circleTokernMaker3(discordMessage, inputStr, mainMsg, discordClient, displaynameDiscord, translate, i18nParams, avatarUrl);
        }
        case /^\S/.test(mainMsg[1]) || !mainMsg[1]: {
            const result = await polaroidTokernMaker(discordMessage, inputStr, mainMsg, discordClient, translate, i18nParams, avatarUrl);
            if (!result.text && !result.sendImage) {
                result.text = failWithHelp(translate, i18nParams);
            }
            return result;
        }
        default: {
            break;
        }
    }
}


const uploadImage = async (discordMessage, discordClient, translate, avatarUrl = null) => {
    let rply = { text: '', sendImage: '' };
    const avatar = await getAvatar(discordMessage, discordClient, avatarUrl)

    if (!avatar) {
        rply.text = translate('token.upload_no_image');
        return rply;
    }
    //reject if url  not JPEG PNGGIFAPNGTIFFMP4MPEGAVIWEBMquicktimex-matroskax-flvx-msvideox-ms-wmv
    if (avatar && !/\.(jpg|jpeg|png|gif)/i.test(avatar)) {
        rply.text = translate('token.upload_invalid_format');
        return rply;
    }

    try {
        const file = [{
            filename: `temp_${Date.now()}.${getFileExtension(avatar)}`,
            url: avatar
        }]

        const response = await imgbox(file);

        rply.text = (response.ok && response.files && response.files[0].url) ? response.files[0].original_url : translate('token.upload_fail_content');
    } catch (error) {
        // Handle specific error cases. Do not dump Axios objects (cookies / CSRF / headers).
        const status = error?.response?.status;
        const code = error?.code;
        const message = error?.message || 'unknown error';
        if (status === 503) {
            console.error('Error uploading image: imgbox.com service unavailable (503)');
            rply.text = translate('token.upload_service_unavailable');
        } else if (code === 'ECONNRESET' || code === 'ETIMEDOUT') {
            console.error('Error uploading image: Connection timeout or reset');
            rply.text = translate('token.upload_timeout');
        } else {
            const statusPart = status ? ` (HTTP ${status})` : '';
            const codePart = code ? ` [${code}]` : '';
            console.error(`Error uploading image: ${message}${statusPart}${codePart}`);
            rply.text = translate('token.upload_fail_content');
        }
    }

    return rply;
}

const circleTokernMaker = async (discordMessage, inputStr, mainMsg, discordClient, translate, i18nParams = {}, avatarUrl = null) => {
    let rply = { text: '', sendImage: '' };
    try {
        const text = await getName(discordMessage, inputStr);
        if (!text) return { text: translate('token.invalid_size'), sendImage: '' };
        const avatar = await getAvatar(discordMessage, discordClient, avatarUrl)
        if (!avatar) {
            rply.text = noReplyImageWithHelp(translate, i18nParams);
            return rply;
        }
        const response = await getImage(avatar);

        const d = new Date();
        let time = d.getTime();
        // Sanitize filename to remove invalid characters
        let sanitizedText = text.text.replaceAll(/[^a-zA-Z0-9]/g, '_').slice(0, 20);
        let name = `temp_${time}_${sanitizedText}.png`

        const token = await tokernMaker2(response, name);
        const circleToken = await maskImage(token, './assets/token/tokenCircleMask.png');
        let newImage = await addTextOnImage2(circleToken, text.text, text.secondLine, name, text.fontSizes)
        if (!newImage) {
            rply.text = failWithHelp(translate, i18nParams)
            return rply;
        }
        rply.sendImage = getTempFilePath(`finally_${name}`);
        return rply;
    } catch (error) {
        console.error('error', error)
        rply.text = failWithHelp(translate, i18nParams)
        return rply;
    }
}
const circleTokernMaker3 = async (discordMessage, inputStr, mainMsg, discordClient, displaynameDiscord, translate, i18nParams = {}, avatarUrl = null) => {
    let rply = { text: '', sendImage: '' };
    try {
        const text = await getName(discordMessage, inputStr);
        if (!text) return { text: translate('token.invalid_size'), sendImage: '' };
        const avatar = await getAvatar(discordMessage, discordClient, avatarUrl)
        if (!avatar) {
            rply.text = noReplyImageWithHelp(translate, i18nParams);
            return rply;
        }
        const response = await getImage(avatar);
        const d = new Date();
        let time = d.getTime();
        // Sanitize filename to remove invalid characters
        let sanitizedText = text.text.replaceAll(/[^a-zA-Z0-9]/g, '_').slice(0, 20);
        let name = `temp_${time}_${sanitizedText}.png`

        const token = await tokernMaker3(response, name);
        const circleToken = await maskImage(token, './assets/token/tokenCircleMask3.png');

        const pattern = GeoPattern.generate((text.text || displaynameDiscord || 'HKTRPG')).toString().replace('width="188" height="70"', 'width="520" height="520"')
        let url = Buffer.from(
            pattern
        )
        let coloredBase = await sharp(url)
            .resize(520, 520)
            .toBuffer();

        coloredBase = await maskImage(coloredBase, './assets/token/ONLINE_TOKEN_BACKGROUND_COLOR3.png');
        const circleToken2 = await sharp(coloredBase)
            .composite(
                [
                    { input: circleToken, top: 0, left: 0 },
                ])
            .toBuffer()
        let newImage = await addTextOnImage2(circleToken2, text.text, text.secondLine, name, text.fontSizes)
        if (!newImage) {
            rply.text = failWithHelp(translate, i18nParams)
            return rply;
        }
        rply.sendImage = getTempFilePath(`finally_${name}`);
        return rply;
    } catch (error) {
        console.error('error', error)
        rply.text = failWithHelp(translate, i18nParams)
        return rply;
    }
}

async function maskImage(path, maskPath) {
    const image = await imagePool.run(() => jimp.read(path));
    const mask = await imagePool.run(() => jimp.read(maskPath));
    image.mask(mask, 0, 0)
    return await imagePool.run(() => image.getBufferAsync(jimp.MIME_PNG));
    //    return await image.writeAsync('./assets/token/test2345.png'); // Returns Promise
}

const polaroidTokernMaker = async (discordMessage, inputStr, mainMsg, discordClient, translate = getT({}), i18nParams = {}, avatarUrl = null) => {
    let rply = { text: '', sendImage: '' };
    try {
        const text = await getName(discordMessage, inputStr);
        if (!text) return { text: translate('token.invalid_size'), sendImage: '' };
        const avatar = await getAvatar(discordMessage, discordClient, avatarUrl)
        if (!avatar) {
            rply.text = failWithHelp(translate, i18nParams);
            return rply;
        }

        const response = await getImage(avatar);
        if (!response) {
            rply.text = failWithHelp(translate, i18nParams);
            return rply;
        }

        const d = new Date();
        let time = d.getTime();
        // Sanitize filename to remove invalid characters
        let sanitizedText = text.text.replaceAll(/[^a-zA-Z0-9]/g, '_').slice(0, 20);
        let name = `temp_${time}_${sanitizedText}.png`

        const token = await tokernMaker(response, name);

        let newImage = await addTextOnImage(token, text.text, text.secondLine, name, text.fontSizes)
        if (!newImage) {
            rply.text = failWithHelp(translate, i18nParams);
            return rply;
        }
        rply.sendImage = getTempFilePath(`finally_${name}`);
        return rply;
    } catch (error) {
        console.error('error', error)
        rply.text = failWithHelp(translate, i18nParams)
        return rply;
    }
}

const getAvatar = async (discordMessage, discordClient, avatarUrl = null) => {
    // Prefetched by Discord gateway for Roll Worker (serializable URL only).
    if (avatarUrl && typeof avatarUrl === 'string') {
        return avatarUrl;
    }
    if (!discordMessage) {
        return null;
    }

    // Handle slash command interactions
    if (discordMessage.interaction) {
        // Check for attachments in the interaction
        if (discordMessage.attachments && discordMessage.attachments.size > 0) {
            const attachmentsArray = [...discordMessage.attachments.values()];
            const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
            return (url && url.url) || null;
        }

        // Check for referenced message (reply)
        if (discordMessage.reference) {
            try {
                const channel = await discordClient.channels.fetch(discordMessage.reference.channelId);
                const referenceMessage = await channel.messages.fetch(discordMessage.reference.messageId);

                // Check for attachments in the referenced message
                if (referenceMessage.attachments && referenceMessage.attachments.size > 0) {
                    const attachmentsArray = [...referenceMessage.attachments.values()];
                    const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
                    if (url && url.url) {
                        return url.url;
                    }
                }

                // Check for embeds with images in the referenced message
                if (referenceMessage.embeds && referenceMessage.embeds.length > 0) {
                    for (const embed of referenceMessage.embeds) {
                        if (embed.image && embed.image.url) {
                            return embed.image.url;
                        }
                        if (embed.thumbnail && embed.thumbnail.url) {
                            return embed.thumbnail.url;
                        }
                    }
                }
            } catch (error) {
                console.error('Error fetching referenced message:', error);
            }
        }

        // Use user's avatar as fallback
        if (discordMessage.author) {
            return discordMessage.author.displayAvatarURL();
        }

        return null;
    }

    // Original code for regular messages
    if (discordMessage.type === 0 && discordMessage.attachments.size === 0) {
        if (!discordMessage.author || !discordMessage.author.displayAvatarURL) {
            return null;
        }
        const member = (discordMessage.guild && await discordMessage.guild.members.fetch(discordMessage.author) || discordMessage.author)
        return member.displayAvatarURL();
    }
    if (discordMessage.type === 0 && discordMessage.attachments.size > 0) {
        const attachmentsArray = [...discordMessage.attachments.values()];
        const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
        return (url && url.url) || null;
    }
    //19 = reply
    if (discordMessage.type === 19) {
        const channel = await discordClient.channels.fetch(discordMessage.reference.channelId);
        const referenceMessage = await channel.messages.fetch(discordMessage.reference.messageId)
        const attachmentsArray = [...referenceMessage.attachments.values()];
        const url = attachmentsArray.find(data => data.contentType && data.contentType.match(/image/i));
        return (url && url.url) || null;
    }
    return null;
}

const getName = async (discordMessage, inputStr) => {
    let content = inputStr.replace(/^\s*\S+[ \t]*/, '');
    let fontSizes = discordMessage?.fontSizes;
    if (!discordMessage?.interaction && /^--size(?:[=\s]|$)/i.test(content)) {
        const match = /^--size(?:=|[ \t]+)(\d{1,2})(?:,(\d{1,2}))?(?=\s|$)[ \t]*/i.exec(content);
        if (!match) return null;
        fontSizes = [Number(match[1]), Number(match[2] || match[1])];
        content = content.slice(match[0].length);
    }
    if (fontSizes?.some(size => size != null && (!Number.isInteger(size) || size < 12 || size > 96))) return null;
    const lines = content.replace(/^\r?\n/, '').split(/\r?\n/);
    if (lines[2]) lines.shift();
    return { text: lines[0], secondLine: lines[1] || '', ...(fontSizes && { fontSizes }) };
};


const getImage = async url => {
    try {
        const { safeFetchBuffer } = require('../modules/roll-worker/safe-fetch');
        const downloaded = await safeFetchBuffer(url, { maxBytes: 8 * 1024 * 1024 });
        return downloaded.buffer;
    } catch (error) {
        console.error('Error fetching image:', error);
        return null;
    }
}
const tokernMaker = async (imageLocation, name) => {
    try {

        let image = await imagePool.run(() => sharp(imageLocation).resize({ height: 387, width: 375, fit: 'outside' }))
        await imagePool.run(() => image.toFile(getTempFilePath(`new_${name}`)))
        let newImage = await sharp((getTempFilePath(`new_${name}`)))
        let metadata = await imagePool.run(() => newImage.metadata());
        const width = Math.min(metadata.width, 375);
        const height = Math.min(metadata.height, 387);
        const left = ((metadata.width - 375) / 2) < 0 ? sharp.gravity.center : Number.parseInt((metadata.width - 375) / 2);
        const top = ((metadata.height - 387) / 2) < 0 ? sharp.gravity.center : Number.parseInt((metadata.height - 387) / 2);
        newImage = await imagePool.run(() => newImage.extract({ left, top, width, height }).toBuffer())
        newImage = await imagePool.run(() => sharp('./views/image/ONLINE_TOKEN.png')
            .composite(
                [{ input: newImage, blend: 'saturate', top: 28, left: 73 }
                ]
            )
            .toBuffer())
        fs.unlinkSync(getTempFilePath(`new_${name}`));
        return newImage;
    } catch (error) {
        console.error('#token 142 error', error)
    }
}


const tokernMaker2 = async (imageLocation, name) => {
    try {

        let image = await imagePool.run(() => sharp(imageLocation).resize({ height: 520, width: 520, fit: 'outside' }))
        await imagePool.run(() => image.toFile(getTempFilePath(`new_${name}`)))
        let newImage = await sharp((getTempFilePath(`new_${name}`)))
        let metadata = await imagePool.run(() => newImage.metadata());
        const width = Math.min(metadata.width, 520);
        const height = Math.min(metadata.height, 520);
        const left = ((metadata.width - 520) / 2) < 0 ? sharp.gravity.center : Number.parseInt((metadata.width - 520) / 2);
        const top = ((metadata.height - 520) / 2) < 0 ? sharp.gravity.center : Number.parseInt((metadata.height - 520) / 2);
        newImage = await imagePool.run(() => newImage.extract({ left, top, width, height }).toBuffer())
        newImage = await imagePool.run(() => sharp('./views/image/ONLINE TOKEN_BASE.png')
            .composite(
                [{ input: newImage, blend: 'saturate', top: 0, left: 0 }
                ]
            )
            .toBuffer())
        fs.unlinkSync(getTempFilePath(`new_${name}`));
        return newImage;
    } catch (error) {
        console.error('#token 142 error', error)
    }
}

const tokernMaker3 = async (imageLocation, name) => {
    try {

        let image = await imagePool.run(() => sharp(imageLocation).resize({ height: 520, width: 520, fit: 'outside' }))
        await imagePool.run(() => image.toFile(getTempFilePath(`new_${name}`)))
        let newImage = await sharp((getTempFilePath(`new_${name}`)))
        let metadata = await imagePool.run(() => newImage.metadata());
        const width = Math.min(metadata.width, 520);
        const height = Math.min(metadata.height, 520);
        const left = ((metadata.width - 520) / 2) < 0 ? sharp.gravity.center : Number.parseInt((metadata.width - 520) / 2);
        const top = ((metadata.height - 520) / 2) < 0 ? sharp.gravity.center : Number.parseInt((metadata.height - 520) / 2);
        newImage = await imagePool.run(() => newImage.extract({ left, top, width, height }).toBuffer())
        newImage = await imagePool.run(() => sharp('./views/image/ONLINE TOKEN_BASE.png')
            .composite(
                [
                    { input: newImage, blend: 'saturate', top: 0, left: 0 },
                ])
            .toBuffer())
        fs.unlinkSync(getTempFilePath(`new_${name}`));
        return newImage;
    } catch (error) {
        console.error('#token 142 error', error)
    }
}

async function addTextOnImage(token, text = '', text2 = '', name, fontSizes) {
    const colorTextBuilder = captionBuilder(fontSizes);
    try {
        const svgBuffer = colorTextBuilder({ text, text2, size: [92, 61], position: 96 });
        let image = await sharp(token)
            .composite([
                {
                    input: svgBuffer,
                    top: 0,
                    left: 0,
                },
            ])
        await imagePool.run(() => image.toFile(getTempFilePath(`finally_${name}`)))
        return true;
    } catch {
        return null;
    }
}

async function addTextOnImage2(token, text = ' ', text2 = ' ', name, fontSizes) {
    const colorTextBuilder = captionBuilder(fontSizes);
    try {
        const svgBuffer = colorTextBuilder({ text, text2, size: [96, 66], position: 96 });
        let image = await sharp(token)
            .composite([
                {
                    input: svgBuffer,
                    top: 0,
                    left: 0,
                },
            ])
        await imagePool.run(() => image.toFile(getTempFilePath(`finally_${name}`)))
        return true;
    } catch {
        return null;
    }
}

async function respondTokenResult(interaction, result, t) {
    const successMsg = t('token.success');
    const failMsg = t('token.fail');

    if (result.sendImage) {
        const payload = { content: successMsg, files: [result.sendImage] };
        if (interaction.deferred && !interaction.replied) {
            await interaction.editReply(payload);
        } else if (!interaction.replied) {
            await interaction.reply(payload);
        }
        fs.unlinkSync(result.sendImage);
        return;
    }

    const responseContent = result.text || failMsg;
    if (interaction.deferred && !interaction.replied) {
        await interaction.editReply({ content: responseContent });
    } else if (!interaction.replied) {
        await interaction.reply({ content: responseContent });
    }
}

async function respondTokenError(interaction, t) {
    const failMsg = t('token.fail');
    try {
        if (interaction.deferred && !interaction.replied) {
            await interaction.editReply({ content: failMsg });
        } else if (!interaction.replied) {
            await interaction.reply({ content: failMsg });
        }
    } catch (replyError) {
        console.error('Error sending error message:', replyError);
    }
}

const discordCommand = [
    {
        data: new SlashCommandBuilder()
            .setName('token')
            .setDescription('【方形相片風格】製作Token')
            .addAttachmentOption(option => option.setName('image').setDescription('上傳圖片').setRequired(true))
            .addStringOption(option => option.setName('text').setDescription('第一行文字').setRequired(false))
            .addStringOption(option => option.setName('text2').setDescription('第二行文字').setRequired(false))
            .addIntegerOption(option => option.setName('size').setDescription('第一行字體大小 (px)').setMinValue(12).setMaxValue(96))
            .addIntegerOption(option => option.setName('size2').setDescription('第二行字體大小 (px)').setMinValue(12).setMaxValue(96)),
        async execute(interaction) {
            const t = getInteractionT(interaction);
            const i18nParams = { locale: interaction._hktrpgLocale, t };
            try {
                if (!interaction.deferred && !interaction.replied) {
                    await interaction.deferReply();
                }

                const text = interaction.options.getString('text') || '';
                const text2 = interaction.options.getString('text2') || '';
                const attachment = interaction.options.getAttachment('image');

                const messageObj = {
                    interaction: true,
                    author: interaction.user,
                    attachments: new Map([['0', attachment]]),
                    fontSizes: [interaction.options.getInteger('size'), interaction.options.getInteger('size2')],
                    content: `.token\n${text}\n${text2}`
                };

                const result = await polaroidTokernMaker(messageObj, messageObj.content, ['.token', text, text2], interaction.client, t, i18nParams);
                await respondTokenResult(interaction, result, t);
                return null;
            } catch (error) {
                console.error('Error in token command:', error);
                await respondTokenError(interaction, t);
                return null;
            }
        }
    },
    {
        data: new SlashCommandBuilder()
            .setName('token2')
            .setDescription('【透明底圓形】製作Token')
            .addAttachmentOption(option => option.setName('image').setDescription('上傳圖片').setRequired(true))
            .addStringOption(option => option.setName('text').setDescription('第一行文字').setRequired(false))
            .addStringOption(option => option.setName('text2').setDescription('第二行文字').setRequired(false))
            .addIntegerOption(option => option.setName('size').setDescription('第一行字體大小 (px)').setMinValue(12).setMaxValue(96))
            .addIntegerOption(option => option.setName('size2').setDescription('第二行字體大小 (px)').setMinValue(12).setMaxValue(96)),
        async execute(interaction) {
            const t = getInteractionT(interaction);
            const i18nParams = { locale: interaction._hktrpgLocale, t };
            try {
                if (!interaction.deferred && !interaction.replied) {
                    await interaction.deferReply();
                }

                const text = interaction.options.getString('text') || '';
                const text2 = interaction.options.getString('text2') || '';
                const attachment = interaction.options.getAttachment('image');

                const messageObj = {
                    interaction: true,
                    author: interaction.user,
                    attachments: new Map([['0', attachment]]),
                    fontSizes: [interaction.options.getInteger('size'), interaction.options.getInteger('size2')],
                    content: `.token2\n${text}\n${text2}`
                };

                const result = await circleTokernMaker(messageObj, messageObj.content, ['.token2', text, text2], interaction.client, t, i18nParams);
                await respondTokenResult(interaction, result, t);
                return null;
            } catch (error) {
                console.error('Error in token2 command:', error);
                await respondTokenError(interaction, t);
                return null;
            }
        }
    },
    {
        data: new SlashCommandBuilder()
            .setName('token3')
            .setDescription('【彩色邊框圓形】製作Token')
            .addAttachmentOption(option => option.setName('image').setDescription('上傳圖片').setRequired(true))
            .addStringOption(option => option.setName('text').setDescription('第一行文字').setRequired(false))
            .addStringOption(option => option.setName('text2').setDescription('第二行文字').setRequired(false))
            .addIntegerOption(option => option.setName('size').setDescription('第一行字體大小 (px)').setMinValue(12).setMaxValue(96))
            .addIntegerOption(option => option.setName('size2').setDescription('第二行字體大小 (px)').setMinValue(12).setMaxValue(96)),
        async execute(interaction) {
            const t = getInteractionT(interaction);
            const i18nParams = { locale: interaction._hktrpgLocale, t };
            try {
                if (!interaction.deferred && !interaction.replied) {
                    await interaction.deferReply();
                }

                const text = interaction.options.getString('text') || '';
                const text2 = interaction.options.getString('text2') || '';
                const attachment = interaction.options.getAttachment('image');

                const messageObj = {
                    interaction: true,
                    author: interaction.user,
                    attachments: new Map([['0', attachment]]),
                    fontSizes: [interaction.options.getInteger('size'), interaction.options.getInteger('size2')],
                    content: `.token3\n${text}\n${text2}`
                };

                const result = await circleTokernMaker3(messageObj, messageObj.content, ['.token3', text, text2], interaction.client, interaction.member.displayName, t, i18nParams);
                await respondTokenResult(interaction, result, t);
                return null;
            } catch (error) {
                console.error('Error in token3 command:', error);
                await respondTokenError(interaction, t);
                return null;
            }
        }
    },
    {
        data: new SlashCommandBuilder()
            .setName('tokenupload')
            .setDescription('【圖片上傳】將圖片上傳至imgur')
            .addAttachmentOption(option => option.setName('image').setDescription('上傳圖片').setRequired(true)),
        async execute(interaction) {
            const t = getInteractionT(interaction);
            try {
                if (!interaction.deferred && !interaction.replied) {
                    await interaction.deferReply();
                }

                const attachment = interaction.options.getAttachment('image');

                const messageObj = {
                    interaction: true,
                    author: interaction.user,
                    attachments: new Map([['0', attachment]])
                };

                const result = await uploadImage(messageObj, interaction.client, t);
                const failMsg = t('token.upload_fail');

                if (result.text && result.text.includes('http')) {
                    if (interaction.deferred && !interaction.replied) {
                        await interaction.editReply({ content: result.text });
                    } else if (!interaction.replied) {
                        await interaction.reply({ content: result.text });
                    }
                } else {
                    const responseContent = result.text || failMsg;
                    if (interaction.deferred && !interaction.replied) {
                        await interaction.editReply({ content: responseContent });
                    } else if (!interaction.replied) {
                        await interaction.reply({ content: responseContent });
                    }
                }
                return null;
            } catch (error) {
                console.error('Error in tokenupload command:', error);
                try {
                    const failMsg = t('token.upload_fail');
                    if (interaction.deferred && !interaction.replied) {
                        await interaction.editReply({ content: failMsg });
                    } else if (!interaction.replied) {
                        await interaction.reply({ content: failMsg });
                    }
                } catch (replyError) {
                    console.error('Error sending error message:', replyError);
                }
                return null;
            }
        }
    }
];


function captionBuilder(fontSizes) {
    return options => renderCaption({ ...options, fontSizes });
}

function renderCaption({ size, text, text2, position, fontSizes }) {
    const singleLine = !text2;
    const fallback = singleLine ? size[0] : size[1];
    const textSize = fontSizes?.[0] ?? fallback;
    const secondSize = fontSizes?.[1] ?? fallback;
    const firstPosition = Math.min(84, 97 - Math.ceil(secondSize / 5.2));
    const escapeText = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    let svgScript = `
    <svg width="520" height="520">
      <style>
      .outline {     paint-order: stroke;     stroke: black;     stroke-width: 5px; }
      .title { fill: #bbafaf; font-size: ${textSize}px; font-weight: bold;}
      .second { font-size: ${secondSize}px; }
      .shadow {
          -webkit-filter: drop-shadow( 3px 3px 2px rgba(0, 0, 0, .7));
          filter: drop-shadow( 3px 3px 2px rgba(0, 0, 0, .7));
          /* Similar syntax to box-shadow */
        }
      </style>
    `;
    svgScript += singleLine ? `<text x="50%" y="${position}%" text-anchor="middle" class="title shadow outline">${escapeText(text)}</text></svg>` :
        `<text x="50%" y="${firstPosition}%" text-anchor="middle" class="title shadow outline">${escapeText(text)}</text>
  <text x="50%" y="97%" text-anchor="middle" class="title second shadow outline">${escapeText(text2)}</text></svg>`;

    return Buffer.from(svgScript);
}
function getFileExtension(imageUrl) {
    const parsedUrl = new URL(imageUrl);
    const pathname = parsedUrl.pathname;
    const extname = path.extname(pathname);
    return extname;
}

module.exports = {
    rollDiceCommand,
    initialize,
    getHelpMessage,
    prefixs,
    gameType,
    gameName,
    discordCommand,
    // Export helper functions for testing
    getAvatar,
    getName,
    getFileExtension,
    colorTextBuilder: renderCaption
};

/**
 * 
 * 
 *    const colors = await getColors(circleToken, {
            count: 1,
            type: 'image/png'
        });
        const rgbColor = colors[0]._rgb;
        let hexColor = rgbToHex(rgbColor[0], rgbColor[1], rgbColor[2])
        const fineColors = generate('#' + hexColor);
        let rgbFineColors = fineColors.map((color) => {
            return hexToRgb(color)
        })
        console.log('rgbFineColors', rgbFineColors)
 */