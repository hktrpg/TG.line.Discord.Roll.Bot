'use strict';
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags,
    SectionBuilder, SeparatorBuilder, TextDisplayBuilder
} = require('discord.js');
const { quickStart, COMMANDS, renderLines } = require('../chat/welcome');
const i18n = require('../i18n/i18n');

const text = value => new TextDisplayBuilder().setContent(value);
const link = (label, url) => '[' + label + '](<' + url + '>)';
const code = value => '`' + value + '`';
const practiceId = /^hktrpg:welcome:(roll|multi|check):([a-z-]+)$/;
const pageId = /^hktrpg:welcome:(join|first):(home|features|links|language):([a-z-]+)$/;

function addHome(card, { sections, copy, locale }) {
    const { greeting, intro, commands, links } = sections;
    card.addTextDisplayComponents(
        text('## ' + greeting.join('\n') + '\n\n**' + intro.title + '**\n' + renderLines(intro, link)),
        text('### ' + commands.title)
    );
    for (const [index, key] of ['roll', 'multi'].entries()) {
        const button = new ButtonBuilder()
            .setCustomId('hktrpg:welcome:' + key + ':' + locale)
            .setStyle(index ? ButtonStyle.Secondary : ButtonStyle.Primary)
            .setLabel(copy[key + '_button']);
        const line = commands.lines[index].replace(COMMANDS[key], code(COMMANDS[key]));
        card.addSectionComponents(new SectionBuilder()
            .addTextDisplayComponents(text(line + '\n' + copy[key]))
            .setButtonAccessory(button));
    }
    card.addTextDisplayComponents(
        text(commands.lines[2].replace(COMMANDS.help, code(COMMANDS.help)) + '　' + copy.help),
        text('-# ' + copy.discord_hint)
    );
    const shortcuts = [links.lines[1], links.lines.at(-1)];
    if (shortcuts.every(url => /^https:\/\//.test(url))) {
        const row = new ActionRowBuilder();
        for (const [i, label] of [copy.guide, copy.support].entries()) {
            row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(shortcuts[i]));
        }
        card.addActionRowComponents(row);
    }
}

function buildCard(data, page = 'home') {
    const { sections, copy, locale, join } = data;
    const { features, links, notes, language } = sections;
    const card = new ContainerBuilder().setAccentColor(0x08_74_68);
    switch (page) {
        case 'features': {
            const list = renderLines(features, link, line => line.startsWith('•') ? line : '\n**' + line + '**');
            card.addTextDisplayComponents(text('## ' + features.title + '\n' + list));
            break;
        }
        case 'links': {
            card.addTextDisplayComponents(text('## ' + links.title + '\n' + renderLines(links, link)))
                .addSeparatorComponents(new SeparatorBuilder())
                .addTextDisplayComponents(text('### ' + notes.title + '\n' + renderLines(notes, link)));
            break;
        }
        case 'language': {
            const lines = language.lines.map(line => line.startsWith('【') ? '\n**' + line + '**'
                : line.replace(/^([./]lang [a-z-]+)\s+/, (_, cmd) => code(cmd) + ' '));
            card.addTextDisplayComponents(text('## ' + language.title + '\n' + copy.syntax + '\n\n' + lines.join('\n')));
            break;
        }
        default: addHome(card, data);
    }
    const nav = new ActionRowBuilder();
    const tabs = { home: copy.home, features: features.title, links: links.title, language: language.title };
    for (const [key, label] of Object.entries(tabs)) {
        if (key === page) continue;
        nav.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel(label)
            .setCustomId(['hktrpg', 'welcome', join ? 'join' : 'first', key, locale].join(':')));
    }
    card.addSeparatorComponents(new SeparatorBuilder()).addActionRowComponents(nav);
    return { flags: MessageFlags.IsComponentsV2, components: [card.toJSON()], allowedMentions: { parse: [] } };
}

async function sendPlain(target, plain) {
    // The original bilingual messages exceed the regular Discord text limit.
    while (plain.length > 2000) {
        const boundary = plain.lastIndexOf('\n', 2000);
        const cut = boundary > 0 ? boundary : 2000;
        await target.send({ content: plain.slice(0, cut), allowedMentions: { parse: [] } });
        plain = plain.slice(cut + (boundary > 0 ? 1 : 0));
    }
    return target.send({ content: plain, allowedMentions: { parse: [] } });
}

async function sendWelcome(target, options) {
    const data = await quickStart(options);
    if (!data.sections) return sendPlain(target, data.plain);
    try {
        return await target.send(buildCard(data));
    } catch (error) {
        if (error.code !== 50_035) throw error;
        return sendPlain(target, data.plain);
    }
}

async function sendFirstWelcome(client, messages, userid, locale) {
    if (!userid || !process.env.mongoURL) return;
    try {
        if (!await messages.newUserChecker(userid, 'Discord')) return;
        const user = await client.users.fetch(userid);
        await sendWelcome(user, { userid, locale });
    } catch (error) {
        if (error.code !== 50_007) console.error('[Discord] first welcome failed', error.code || error.name);
    }
}

async function handleButton(interaction) {
    const nav = pageId.exec(interaction.customId);
    if (!nav) return handlePractice(interaction);
    const [, type, page, locale] = nav;
    if (!i18n.SUPPORTED_LOCALES.includes(locale)) return false;
    // Only edit a private message. A shared welcome stays on its first page.
    if (interaction.guildId && !interaction.message?.flags?.has(MessageFlags.Ephemeral)) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    } else {
        await interaction.deferUpdate();
    }
    const data = await quickStart({ join: type === 'join', locale });
    await interaction.editReply(buildCard(data, page));
    return true;
}

async function handlePractice(interaction) {
    const match = practiceId.exec(interaction.customId);
    if (!match || !i18n.SUPPORTED_LOCALES.includes(match[2])) return false;
    await interaction.deferReply(interaction.guildId ? { flags: MessageFlags.Ephemeral } : {});
    const [, action, locale] = match;
    await i18n.init();
    const t = i18n.createTranslator(locale);
    // Keep the previous single-check button working on older cards.
    const multi = action === 'multi';
    const inputStr = multi ? 'cc 80' : (action === 'check' ? 'cc 60' : COMMANDS.roll);
    let content = t('welcome.quick_start.practice_failed');
    try {
        const roller = action === 'roll' ? require('../../roll/rollbase') : require('../../roll/2-coc');
        const results = [];
        for (let index = 0; index < (multi ? 5 : 1); index++) {
            const result = await roller.rollDiceCommand({ inputStr, mainMsg: inputStr.split(' '), locale, t, botname: 'Discord' });
            if (!result?.text) break;
            results.push((multi ? (index + 1) + '# ' : '') + result.text.trim());
        }
        if (results.length === (multi ? 5 : 1)) {
            content = '**' + t('welcome.quick_start.practice') + '**\n' + results.join('\n')
                + '\n' + t('welcome.quick_start.next_' + action);
        }
    } catch (error) {
        console.error('[Discord] welcome practice failed', error.name);
    }
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
    return true;
}

module.exports = { buildCard, sendWelcome, sendFirstWelcome, handleButton, handlePractice };
