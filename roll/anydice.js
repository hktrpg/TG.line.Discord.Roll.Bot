'use strict';

const { SlashCommandBuilder } = require('discord.js');
const { getT } = require('../modules/i18n/roll-i18n.js');
const { distribution, percent } = require('../utils/dice-distribution.js');

const gameName = params => getT(params)('anydice.game_name');
const getHelpMessage = params => getT(params)('anydice.help');
const pageSize = 20;

async function rollDiceCommand(params) {
    const t = getT(params);
    const [, expression, ...args] = params.mainMsg;
    const reply = { default: 'on', type: 'text', text: getHelpMessage(params) };
    if (!expression || /^help$/i.test(expression)) return reply;
    const mode = /^(?:atmost|atleast|exact)$/i.test(args[0]) ? args.shift().toLowerCase() : 'exact';
    if (args.length > 1 || (args.length === 1 && !/^[1-9]\d{0,2}$/.test(args[0]))) return reply;
    const data = distribution(expression);
    if (!data) return reply;
    const page = Number(args[0] || 1);
    const pages = Math.ceil(data.counts.length / pageSize);
    if (page > pages) return reply;
    const lines = [expression + ' · ' + t('anydice.mean') + ' ' + data.mean.toFixed(2)
        + ' · ' + data.min + '…' + data.max + ' · ' + page + '/' + pages];
    const start = (page - 1) * pageSize;
    let before = data.counts.slice(0, start).reduce((a, b) => a + b, 0n);
    for (let i = start; i < Math.min(data.counts.length, start + pageSize); i++) {
        const ways = data.counts[i];
        const shown = mode === 'atmost' ? before + ways : mode === 'atleast' ? data.total - before : ways;
        const sign = mode === 'atmost' ? '≤' : mode === 'atleast' ? '≥' : '=';
        lines.push(sign + ' ' + (data.min + i) + '   ' + percent(shown, data.total));
        before += ways;
    }
    if (page < pages) lines.push('.anydice ' + expression + ' ' + mode + ' ' + (page + 1));
    return { ...reply, text: lines.join('\n') };
}

const discordCommand = [{
    data: new SlashCommandBuilder().setName('anydice').setDescription('計算骰子機率分布及期望值')
        .addStringOption(option => option.setName('dice').setDescription('4d6kh3+2 或 2d6 atmost 1').setRequired(true)),
    async execute(interaction) { return '.anydice ' + interaction.options.getString('dice'); }
}];

module.exports = {
    gameName, gameType: () => 'Dice:anydice', prefixs: () => [{ first: /^\.anydice$/i, second: null }],
    initialize: () => ({}), getHelpMessage, rollDiceCommand, discordCommand
};
