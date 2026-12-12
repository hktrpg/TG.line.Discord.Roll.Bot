'use strict';

const gameName = () => '【Discord 身份派發】 .identity';
const getHelpMessage = () => [
    '.identity open wolf / undercover　建立一局，主持人亦要自行加入。',
    '.identity join　加入本頻道遊戲（3 至 10 人）。',
    '.identity start　主持人隨機分派身份。wolf 另留三張中央牌，undercover 會派兩種相近詞語。',
    '.identity me　由自己私訊領取，可重領同一張。請先允許私訊。',
    '.identity close　主持人或管理員結束。遊戲限時 30 分鐘，Bot 重啟會清除。'
].join('\n');

async function rollDiceCommand({ mainMsg, botname, channelid, groupid }) {
    const reply = { type: 'text', default: 'on', text: getHelpMessage() };
    if (botname !== 'Discord' || !channelid || !groupid) {
        reply.text = '此功能只適用於 Discord 伺服器頻道。';
        return reply;
    }
    const action = mainMsg[1]?.toLowerCase();
    if (['open', 'join', 'start', 'me', 'close'].includes(action)) {
        reply.identityAction = { action, mode: mainMsg[2]?.toLowerCase() };
        reply.text = '身份派發需要 Discord 連線。';
    }
    return reply;
}

module.exports = {
    gameName, getHelpMessage, rollDiceCommand,
    initialize: () => ({}), gameType: () => 'Tool:identity:hktrpg',
    prefixs: () => [{ first: /^\.identity$/i, second: null }], discordCommand: []
};
