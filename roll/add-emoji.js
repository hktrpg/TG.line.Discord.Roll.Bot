'use strict';

const { getT } = require('../modules/i18n/roll-i18n.js');
const { resolveReactions } = require('../modules/discord/reply-reactions.js');

const gameName = params => getT(params)('emoji.game_name');
const getHelpMessage = params => getT(params)('emoji.help');

async function rollDiceCommand(params) {
    const t = getT(params);
    const [, ...words] = params.mainMsg;
    const result = { default: 'on', type: 'text', text: '' };
    if (words.length === 0 || /^help$/i.test(words[0])) result.text = getHelpMessage(params);
    else if (params.botname !== 'Discord') result.text = t('emoji.discord_only');
    else {
        const reactions = resolveReactions(words);
        if (reactions) result.replyReactions = reactions;
        else result.text = t('emoji.invalid');
    }
    return result;
}

module.exports = {
    gameName, gameType: () => 'Tool:emoji:hktrpg', prefixs: () => [{ first: /^\.emoji$/i, second: null }],
    initialize: () => ({}), getHelpMessage, rollDiceCommand, discordCommand: []
};
