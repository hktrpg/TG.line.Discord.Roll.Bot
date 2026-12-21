"use strict";
if (!process.env.mongoURL) {
    return;
}
const { createHash, randomUUID } = require('node:crypto');
const math = require('mathjs');
const { SlashCommandBuilder } = require('discord.js');
const schema = require('../modules/db/schema.js');
const { getT, resolveHelp, resolveGameName } = require('../modules/i18n/roll-i18n.js');
const rollDice = require('./rollbase').rollDiceCommand;
const gameName = function (params = {}) {
    return resolveGameName(params, 'init.game_name', '【先攻表功能】 .in (remove clear reroll help) .init');
}
const gameType = function () {
    return 'Tool:trpgInit:hktrpg'
}
const prefixs = function () {
    return [{
        first: /(^[.]init$)|(^[.]initn$)|(^[.]in$)/ig,
        second: null
    }]
}
const getHelpMessage = async function (params = {}) {
    return resolveHelp(params, 'init.help');
}
const initialize = function () {
    return;
}

// Use the same order for display and turn selection. Stable ties retain registration order.
function initiativeOrder(table) {
    return [...table.list].sort((a, b) => b.result - a.result);
}

function changeRoster(table, mutate) {
    const before = initiativeOrder(table);
    const current = before[table.turn] || before[0];
    mutate();
    if (!table.active || !current) return;
    const after = initiativeOrder(table);
    if (after.length === 0) {
        table.active = false;
        table.turn = 0;
        return;
    }
    // An edit keeps the same entry object. Removing the actor passes play to its successor.
    const index = after.indexOf(current);
    if (index !== -1) {
        table.turn = index;
    } else if (table.turn < after.length) {
        table.turn = after.indexOf(before[table.turn + 1]);
    } else {
        table.turn = 0;
        table.round++;
    }
}

const MAX_WRITE_ATTEMPTS = 12;

// The built-in unique _id index protects first registration, even with autoIndex disabled.
// Legacy tables keep their existing IDs. A new revision per write also distinguishes a
// cleared and recreated table from a pending write against its previous incarnation.
async function persistTable(table, clear) {
    const { _id, groupID, revision, list, turn, round, active } = table;
    const match = { _id, groupID, revision: revision ?? null };
    if (clear) {
        const result = await schema.init.deleteOne(match);
        return result.deletedCount === 1;
    }
    const fields = { list, turn, round, active, revision: randomUUID() };
    if (_id) {
        const result = await schema.init.updateOne(match, { $set: fields }, { runValidators: true });
        return result.matchedCount === 1;
    }
    const id = createHash('sha256').update('initiative:' + groupID).digest('hex').slice(0, 24);
    try {
        await schema.init.create({ _id: id, groupID, ...fields });
        return true;
    } catch (error) {
        if (error.code === 11_000) return false;
        throw error;
    }
}

async function rollDiceCommand(params) {
    const { groupid, channelid, locale, t, mainMsg, botname } = params;
    const i18nParams = { locale, t };
    const translate = getT(i18nParams);
    const reply = text => ({ default: 'on', type: 'text', text });
    if (/^help$/i.test(mainMsg[1]) && /^\.in(?:it)?$/i.test(mainMsg[0])) {
        const help = await getHelpMessage(i18nParams);
        return { ...reply(help + (botname === 'Line' ? translate('init.line_friend_hint') : '')), quotes: true };
    }
    if (!groupid && mainMsg[1]) return reply(translate('init.group_only'));
    const groupID = String(channelid || groupid || '');
    const rolls = new Map();
    // Replaying a write conflict must never reroll the player's dice.
    function rollOnce(key, formula) {
        if (!rolls.has(key)) rolls.set(key, countInit(formula));
        return rolls.get(key);
    }
    try {
        for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
            const tables = await schema.init.find({ groupID }).limit(2).lean();
            if (tables.length > 1) return reply(translate('init.duplicate_tables'));
            const table = tables[0] || { groupID, list: [], active: false, turn: 0, round: 0 };
            const action = await applyCommand(table, params, translate, rollOnce);
            if (!action.write || await persistTable(table, action.clear)) return reply(action.text);
        }
    } catch (error) {
        console.error('[Initiative] command failed', error.name, error.code);
    }
    return reply(translate('init.write_unconfirmed'));
}

async function applyCommand(table, params, translate, rollOnce) {
    const { mainMsg, displaynameDiscord, displayname, locale, t } = params;
    const i18nParams = { locale, t };
    const command = mainMsg[0].toLowerCase();
    const arg = mainMsg[1] || '';
    const name = mainMsg.slice(2).join(' ').trim() || displaynameDiscord || displayname || 'Sad';
    const read = text => ({ text });
    const save = text => ({ text, write: true });
    const show = () => showInit(table, i18nParams);

    if (command === '.in') {
        const entry = table.list.find(c => c.name.toLowerCase() === name.toLowerCase());
        if (/^clear$/i.test(arg)) {
            if (!table._id) return read(translate('init.clear_not_found'));
            return { ...save(translate('init.clear_success')), clear: true };
        }
        if (/^remove$/i.test(arg)) {
            if (!entry) return read(translate('init.remove_not_found', { name }));
            changeRoster(table, () => table.list.splice(table.list.indexOf(entry), 1));
            return save(translate('init.remove_success', { name }));
        }
        if (/^reroll$/i.test(arg)) {
            if (table.list.length === 0) return read(translate('init.table_not_found'));
            const scores = await Promise.all(table.list.map(c => rollOnce(c._id + ':' + c.formula, c.formula)));
            if (scores.some(value => value == null || !Number.isFinite(Number(value)))) return read(translate('init.add_hint'));
            changeRoster(table, () => {
                for (const [index, character] of table.list.entries()) character.result = Number(scores[index]);
            });
            return save(show());
        }
        if (/^[+*/-]\d+/.test(arg)) {
            if (!table._id) return read(translate('init.table_not_found'));
            if (!entry) return read(translate('init.char_not_found', { name }));
            changeRoster(table, () => { entry.result = math.evaluate(entry.result + arg); });
            return save(translate('init.stat_updated', { name: entry.name, action: arg })
                + '\n' + translate('init.current_init', { value: entry.result }));
        }
        const score = /^\w+/.test(arg) ? await rollOnce('registration', arg) : null;
        if (score == null || !Number.isFinite(Number(score))) return read(translate('init.add_hint'));
        const result = Number(score);
        changeRoster(table, () => {
            if (entry) Object.assign(entry, { result, formula: arg });
            else table.list.push({ name, result, formula: arg });
        });
        return save(translate('init.init_value', { name: entry?.name || name, value: result }));
    }

    if (command === '.initn') {
        return read(table.list.length > 0 ? showInitn(table, i18nParams) : translate('init.table_not_found'));
    }
    if (table.list.length === 0) return read(translate('init.empty_table'));
    if (!arg) return read(show());
    if (/^start$/i.test(arg) || (/^next$/i.test(arg) && !table.active)) {
        table.active = true;
        table.turn = 0;
        table.round = 1;
    } else if (/^next$/i.test(arg)) {
        table.turn = (table.turn + 1) % table.list.length;
        if (table.turn === 0) table.round++;
    } else if (/^end$/i.test(arg)) {
        table.active = false;
        return save(translate('init.combat_end'));
    } else if (/^round$/i.test(arg)) {
        const round = Number.parseInt(mainMsg[2], 10);
        if (!(round > 0)) return read(translate('init.invalid_round'));
        table.round = round;
        return save(translate('init.round_updated', { round, table: show() }));
    } else if (/^stats$/i.test(arg)) {
        const characterName = mainMsg[2];
        if (!characterName) return read(translate('init.name_required'));
        const character = table.list.find(c => c.name === characterName);
        if (!character) return read(translate('init.char_not_found', { name: characterName }));
        const status = mainMsg[3];
        character.status = status;
        return save(translate(status ? 'init.status_updated' : 'init.status_cleared',
            { name: characterName, status, table: show() }));
    } else {
        const target = mainMsg.slice(1).join(' ').trim();
        const index = initiativeOrder(table).findIndex(c => c.name.toLowerCase() === target.toLowerCase());
        if (index === -1) return read(translate('init.char_not_found', { name: target }));
        if (!table.active) table.round = 1;
        table.active = true;
        table.turn = index;
    }
    return save(show());
}

async function countInit(num) {
    let result;
    let temp = await rollDice({
        mainMsg: [num]
    })
    if (temp && temp.text) {
        result = temp.text.match(/[+-]?([0-9]*[.])?[0-9]+$/)?.[0];
    } else if (/^[+-]?([0-9]*[.])?[0-9]+$/.test(num)) {
        result = num;
    }
    return result;
}

function showInit(doc, i18nParams = {}) {
    const translate = getT(i18nParams);
    const list = initiativeOrder(doc);

    if (!doc.active) {
        let result = translate('init.table_title') + '\n';
        for (let i = 0; i < list.length; i++) {
            if (i == list.length - 1) {
                result += "└ ";
            } else if (i == 0) {
                result += "┌ ";
            } else {
                result += "├ ";
            }
            result += list[i].name + ' - ' + list[i].result + '\n';
        }
        result += translate('init.table_start_hint');
        return result;
    }

    let result = translate('init.round_header', { round: doc.round }) + '\n';
    for (let i = 0; i < list.length; i++) {
        let isCurrentTurn = i === doc.turn;
        if (i == list.length - 1) {
            result += "└ ";
        } else if (i == 0) {
            result += "┌ ";
        } else {
            result += "├ ";
        }
        result += list[i].name + ' - ' + list[i].result;
        if (list[i].status) {
            result += ` (${list[i].status})`;
        }
        if (isCurrentTurn) {
            result += ' ◀';
        }
        result += '\n';
    }
    result += translate('init.command_hint');
    return result;
}
function showInitn(doc, i18nParams = {}) {
    const translate = getT(i18nParams);
    let result = translate('init.table_title_asc') + '\n';
    const list = [...doc.list].sort((a, b) => a.result - b.result);
    for (let i = 0; i < list.length; i++) {
        if (i == list.length - 1) {
            result += "└ ";
        } else
            if (i == 0) {
                result += "┌ ";
            } else {
                result += "├ ";
            }

        result += list[i].name + ' - ' + list[i].result + '\n';
    }
    return result;
}


const discordCommand = [
    {
        data: new SlashCommandBuilder()
            .setName('in')
            .setDescription('先攻表系統')
            .addSubcommand(subcommand =>
                subcommand
                    .setName('add')
                    .setDescription('新增角色到先攻表')
                    .addStringOption(option =>
                        option.setName('roll')
                            .setDescription('擲骰或數值，如 1d20+3 或 15')
                            .setRequired(true))
                    .addStringOption(option =>
                        option.setName('name')
                            .setDescription('角色名稱(選填)')))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('remove')
                    .setDescription('從先攻表移除角色')
                    .addStringOption(option =>
                        option.setName('name')
                            .setDescription('要移除的角色名稱')
                            .setRequired(true)))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('clear')
                    .setDescription('清空整個先攻表'))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('reroll')
                    .setDescription('重擲所有角色的先攻'))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('modify')
                    .setDescription('修改先攻值')
                    .addStringOption(option =>
                        option.setName('value')
                            .setDescription('修改值，如 +3 或 -2')
                            .setRequired(true))
                    .addStringOption(option =>
                        option.setName('name')
                            .setDescription('要修改的角色名稱')
                            .setRequired(true))),
        async execute(interaction) {
            const subcommand = interaction.options.getSubcommand();
            switch (subcommand) {
                case 'add': {
                    const roll = interaction.options.getString('roll');
                    const name = interaction.options.getString('name');
                    return `.in ${roll}${name ? ' ' + name : ''}`;
                }
                case 'remove': {
                    const removeName = interaction.options.getString('name');
                    return `.in remove ${removeName}`;
                }
                case 'clear':
                    return '.in clear';
                case 'reroll':
                    return '.in reroll';
                case 'modify': {
                    const value = interaction.options.getString('value');
                    const modifyName = interaction.options.getString('name');
                    return `.in ${value} ${modifyName}`;
                }
            }
        }
    },
    {
        data: new SlashCommandBuilder()
            .setName('init')
            .setDescription('先攻表相關指令')
            .addSubcommand(subcommand =>
                subcommand
                    .setName('show')
                    .setDescription('顯示先攻表(大到小排序)'))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('start')
                    .setDescription('開始戰鬥輪'))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('next')
                    .setDescription('進入下一回合'))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('end')
                    .setDescription('結束戰鬥輪'))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('jump')
                    .setDescription('跳至指定角色')
                    .addStringOption(option =>
                        option.setName('name')
                            .setDescription('角色名稱')
                            .setRequired(true)))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('stats')
                    .setDescription('為角色附加狀態')
                    .addStringOption(option =>
                        option.setName('name')
                            .setDescription('角色名稱')
                            .setRequired(true))
                    .addStringOption(option =>
                        option.setName('status')
                            .setDescription('狀態內容 (留空以清除)')))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('round')
                    .setDescription('設定當前回合數')
                    .addIntegerOption(option =>
                        option.setName('number')
                            .setDescription('回合數')
                            .setRequired(true))),
        async execute(interaction) {
            const subcommand = interaction.options.getSubcommand();
            switch (subcommand) {
                case 'show':
                    return '.init';
                case 'start':
                    return '.init start';
                case 'next':
                    return '.init next';
                case 'end':
                    return '.init end';
                case 'jump': {
                    const name = interaction.options.getString('name');
                    return `.init ${name}`;
                }
                case 'stats': {
                    const name = interaction.options.getString('name');
                    const status = interaction.options.getString('status');
                    return `.init stats ${name}${status ? ' ' + status : ''}`;
                }
                case 'round': {
                    const number = interaction.options.getInteger('number');
                    return `.init round ${number}`;
                }
            }
        }
    },
    {
        data: new SlashCommandBuilder()
            .setName('initn')
            .setDescription('顯示先攻表(小到大排序)'),
        async execute() {
            return '.initn';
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
    discordCommand
};
