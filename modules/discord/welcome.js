'use strict';
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags,
    SectionBuilder, SeparatorBuilder, TextDisplayBuilder
} = require('discord.js');
const { quickStart, COMMANDS } = require('../chat/welcome');
const i18n = require('../i18n/i18n');

const text = value => new TextDisplayBuilder().setContent(value);
const link = (label, url) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
const practiceId = /^hktrpg:welcome:(roll|check):([a-z-]+)$/;

function buildCard({ title, language, locale, copy, guide, support }) {
    const card = new ContainerBuilder().setAccentColor(0x08_74_68)
        .addTextDisplayComponents(text('## 🎲 ' + title));
    for (const key of ['roll', 'check']) {
        const button = new ButtonBuilder()
            .setCustomId('hktrpg:welcome:' + key + ':' + locale)
            .setStyle(key === 'roll' ? ButtonStyle.Primary : ButtonStyle.Secondary)
            .setLabel(copy[key + '_button']);
        card.addSectionComponents(new SectionBuilder()
            .addTextDisplayComponents(text('`' + COMMANDS[key] + '`  ' + copy[key]))
            .setButtonAccessory(button));
    }
    card.addTextDisplayComponents(text('-# ' + copy.discord_hint))
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(text('`bothelp`  ' + copy.help + '\n' + language))
        .addActionRowComponents(new ActionRowBuilder().addComponents(link(copy.guide, guide), link(copy.support, support)))
        .addTextDisplayComponents(text('-# ' + copy.more));
    return { flags: MessageFlags.IsComponentsV2, components: [card.toJSON()], allowedMentions: { parse: [] } };
}

async function sendWelcome(target, options) {
    const data = await quickStart(options);
    try {
        return await target.send(buildCard(data));
    } catch (error) {
        // Retry only a rejected payload. A timeout may already have delivered the card.
        if (error.code !== 50_035) throw error;
        return target.send({ content: data.plain, allowedMentions: { parse: [] } });
    }
}

async function sendFirstWelcome(client, messages, userid, locale) {
    if (!userid || !process.env.mongoURL) return;
    try {
        if (!await messages.newUserChecker(userid, 'Discord')) return;
        const user = await client.users.fetch(userid);
        await sendWelcome(user, { userid, locale });
    } catch (error) {
        // Closed DMs must not divert the welcome into a public channel.
        if (error.code !== 50_007) console.error('[Discord] first welcome failed', error.code || error.name);
    }
}

async function handlePractice(interaction) {
    const match = practiceId.exec(interaction.customId);
    if (!match || !i18n.SUPPORTED_LOCALES.includes(match[2])) return false;
    // Acknowledge before loading the dice modules. Never edit the shared welcome.
    await interaction.deferReply(interaction.guildId ? { flags: MessageFlags.Ephemeral } : {});
    const [, action, locale] = match;
    await i18n.init();
    const t = i18n.createTranslator(locale);
    const inputStr = COMMANDS[action];
    let content = t('welcome.quick_start.practice_failed');
    try {
        // Fixed examples only. No user/group IDs, campaign records, or XP.
        const roller = action === 'roll' ? require('../../roll/rollbase') : require('../../roll/2-coc');
        const result = await roller.rollDiceCommand({ inputStr, mainMsg: inputStr.split(' '), locale, t, botname: 'Discord' });
        if (result?.text) {
            content = '**' + t('welcome.quick_start.practice') + '**\n' + result.text.trim()
                + '\n' + t('welcome.quick_start.next_' + action);
        }
    } catch (error) {
        console.error('[Discord] welcome practice failed', error.name);
    }
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
    return true;
}

module.exports = { buildCard, sendWelcome, sendFirstWelcome, handlePractice };
