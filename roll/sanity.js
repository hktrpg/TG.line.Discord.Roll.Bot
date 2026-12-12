'use strict';

const schema = require('../modules/db/schema.js');
const { getT } = require('../modules/i18n/roll-i18n.js');

const gameName = params => getT(params)('sanity.game_name');
const getHelpMessage = params => getT(params)('sanity.help');
const validName = value => /^[\p{L}\p{M}\p{N} _-]{1,32}$/u.test(value);
const validLoss = value => /^(?:\d{1,3}|(?:[1-9]|1\d|20)d(?:[2-9]|[1-9]\d|100)(?:[+-]\d{1,2})?)$/i.test(value);

function formatRecord(record, t) {
    const scope = t(record.channelid ? 'sanity.channel' : 'sanity.group');
    const lines = [scope + (record.name ? ' · ' + record.name : '') + ' · SAN ' + record.value];
    for (const item of record.history.toReversed()) {
        lines.push(item.formula + ' · D100=' + item.roll + ' · ' + item.before + ' → ' + item.after);
    }
    return lines.join('\n');
}

async function handle(params, t) {
    const [, verb = '', ...args] = params.mainMsg;
    const user = String(params.userid || '');
    const channel = String(params.channelid || '');
    const scope = { botname: String(params.botname || ''), groupid: String(params.groupid || '') };
    if (!verb || /^help$/i.test(verb)) return getHelpMessage(params);
    if (!scope.groupid || !scope.botname || !user) return t('sanity.group_only');
    const records = schema.sanityRecord;
    if (!records) return t('sanity.offline');
    const key = (userid, channelid) => JSON.stringify([scope.botname, scope.groupid, channelid, userid]);

    if (/^set(?:channel)?$/i.test(verb)) {
        const name = args.slice(1).join(' ');
        const channelid = /^setchannel$/i.test(verb) ? channel : '';
        if ((!channelid && /^setchannel$/i.test(verb)) || !/^\d{1,3}$/.test(args[0]) ||
            Number(args[0]) > 100 || (name && !validName(name))) return getHelpMessage(params);
        const value = Number(args[0]);
        const updated = await records.findOneAndUpdate({ _id: key(user, channelid) }, {
            $set: { ...scope, channelid, value, ...(name && { name }) }, $inc: { revision: 1 }
        }, { upsert: true, returnDocument: 'after', runValidators: true }).lean();
        return formatRecord({ ...updated, history: [] }, t);
    }

    const show = /^show$/i.test(verb);
    const change = /^[+-]\d{1,3}$/.test(verb);
    const name = show ? args.join(' ') : '';
    const loss = verb.split('/');
    if ((name && !validName(name)) || (!show && (args.length > 0 ||
        (!change && (loss.length !== 2 || !loss.every(validLoss)))))) return getHelpMessage(params);

    const subject = show && params.sanityReplyId != null ? params.sanityReplyId : user;
    if (!name && !subject) return t('sanity.missing');
    let record;
    for (const channelid of channel ? [channel, ''] : ['']) {
        if (name) {
            const matches = await records.find({ ...scope, channelid, name }).limit(2).lean();
            if (matches.length > 1) return t('sanity.ambiguous');
            record = matches[0];
        } else {
            record = await records.findById(key(subject, channelid)).lean();
        }
        if (record) break;
    }
    if (!record) return t('sanity.missing');
    if (show) return formatRecord(record, t);

    const before = record.value;
    const update = { $inc: { revision: 1 } };
    let text, after;
    if (change) {
        after = before + Number(verb);
        if (after < 0 || after > 100) return t('sanity.range');
        text = 'SAN ' + before + ' → ' + after;
    } else {
        // The exact same roll drives both the printed result and the persisted value.
        const check = require('./2-coc.js').storedSanCheck(before, verb, params.botname, t);
        after = check.after;
        if (!Number.isInteger(after) || after < 0 || after > before) return t('sanity.invalid');
        text = check.text;
        const entry = { checkedAt: new Date(), formula: verb, roll: check.roll, before, after };
        update.$push = { history: { $each: [entry], $slice: -20 } };
    }
    update.$set = { value: after };
    const result = await records.updateOne({ _id: record._id, revision: record.revision }, update, { runValidators: true });
    return result.matchedCount === 1 ? text : t('sanity.conflict');
}

async function rollDiceCommand(params) {
    const t = getT(params);
    const reply = { default: 'on', type: 'text' };
    try {
        return { ...reply, text: await handle(params, t) };
    } catch {
        return { ...reply, text: t('sanity.offline') };
    }
}

module.exports = {
    gameName, gameType: () => 'Tool:sanity:hktrpg', prefixs: () => [{ first: /^\.san$/i, second: null }],
    initialize: () => ({}), getHelpMessage, rollDiceCommand, discordCommand: []
};
