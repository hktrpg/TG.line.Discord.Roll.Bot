'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { getT } = require('../modules/i18n/roll-i18n');

const locales = new Map();
for (const [locale, aliases] of Object.entries({
    zh_TW: '中 中文 chinese', en_US: '美 us', de: '德 german', ja: '日 日本 japan japanese',
    fr: '法 french', ru: '俄 russian', ko: '韓 韩 korean', en_GB: '英 english',
    af_ZA: '非 afrikaans', cs_CZ: '捷克 czech', ar: '阿拉伯 arabic', el: '希臘 希腊 greek',
    en_IN: '印度 india', es: '西班牙 spanish', he: '希伯來 希伯来 hebrew', it: '意大利 italian',
    uk: '烏克蘭 乌克兰 ukrainian', vi: '越南 vietnamese'
})) {
    for (const word of aliases.split(' ')) locales.set(word, locale);
}

function parseOptions(args) {
    let locale, sex, count, card;
    for (const arg of args) {
        const token = arg.toLowerCase();
        if (locales.has(token) && !locale) locale = locales.get(token);
        else if (/^(?:male|男)$/.test(token) && !sex) sex = 'male';
        else if (/^(?:female|女)$/.test(token) && !sex) sex = 'female';
        else if (/^(?:[1-9]|10)$/.test(token) && !count) count = Number(token);
        else if (token === 'card' && !card) card = true;
        else return null;
    }
    return { locale: locale || 'ja', sex: sex || 'female', count: count || 1, card };
}

function compact(text, limit) {
    const value = text.replaceAll(/\s+/g, ' ').trim();
    if (value.length <= limit) return value;
    return value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function character(faker, sex, card) {
    const name = faker.person.fullName({ sex });
    if (!card) return name;
    // No real addresses for email or dialable numbers. The portrait URL contains no user data.
    const id = faker.string.numeric(6);
    const location = faker.location.city() + ' ' + faker.location.street();
    return [
        compact(name, 20) + ' · ' + compact(faker.company.name(), 16),
        compact(location, 24),
        '+000-' + id + ' · npc' + id + '@example.invalid',
        '<' + faker.image.personPortrait({ sex }) + '>'
    ].join('\n');
}

const gameName = params => getT(params)('faker.game_name');
const getHelpMessage = params => getT(params)('faker.help');

async function rollDiceCommand(params) {
    const options = parseOptions(params.mainMsg.slice(1));
    const reply = { default: 'on', type: 'text', text: '' };
    if (!options) return { ...reply, text: getHelpMessage(params) };
    // The path comes from our alias table. Only load a locale when a character is requested.
    const { faker } = require('@faker-js/faker/locale/' + options.locale);
    const entries = Array.from({ length: options.count }, () => character(faker, options.sex, options.card));
    const notice = options.card ? getT(params)('faker.fiction') + '\n' : '';
    return { ...reply, text: notice + entries.join(options.card ? '\n\n' : '\n') };
}

const discordCommand = [{
    data: new SlashCommandBuilder().setName('faker').setDescription('產生虛構角色姓名或名片')
        .addStringOption(option => option.setName('options').setDescription('3 日 女 card')),
    async execute(interaction) {
        const options = interaction.options.getString('options');
        return options ? '.faker ' + options : '.faker';
    }
}];

module.exports = {
    gameName, gameType: () => 'Tool:faker:hktrpg', prefixs: () => [{ first: /^\.faker$/i, second: null }],
    initialize: () => ({}), getHelpMessage, rollDiceCommand, discordCommand
};
