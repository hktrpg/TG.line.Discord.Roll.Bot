'use strict';

const { randomInt } = require('node:crypto');
const rooms = new Map();
const pairs = [['海灘', '泳池'], ['電車', '火車'], ['小說', '漫畫'], ['雨衣', '雨傘'], ['茶壺', '水壺'], ['太陽', '月亮']];

function deal(game) {
    const size = game.players.size;
    let cards;
    if (game.mode === 'wolf') {
        cards = ['狼人', '狼人', '占卜師', '交換者', '搗蛋鬼', ...Array.from({ length: size - 2 }, () => '村民')];
    } else {
        const pair = pairs[randomInt(pairs.length)];
        const common = randomInt(2);
        cards = Array.from({ length: size }, (_, i) => pair[i ? common : 1 - common]);
    }
    for (let i = cards.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [cards[i], cards[j]] = [cards[j], cards[i]];
    }
    for (const id of game.players.keys()) game.players.set(id, cards.pop());
    game.started = true;
}

// Handle private data only on the Discord gateway. Never return a role to the public reply path.
async function playIdentity(message, { action, mode }, isAdmin) {
    const user = message.author || message.user;
    if (!user?.id || user.bot || !message.guildId || !message.channelId) return '請在伺服器頻道使用。';
    const now = Date.now();
    for (const [key, room] of rooms) if (room.until <= now) rooms.delete(key);
    const key = message.guildId + ':' + message.channelId;
    const game = rooms.get(key);
    if (action === 'open') {
        if (game) return '本頻道已有一局。';
        if (!['wolf', 'undercover'].includes(mode)) return '.identity open wolf / undercover';
        if (rooms.size >= 500) return '目前遊戲數目已達上限。';
        rooms.set(key, { host: user.id, mode, players: new Map(), until: now + 30 * 60_000 });
        return '已開局 ' + mode + '，請用 .identity join 加入。';
    }
    if (!game) return '本頻道未開局，或遊戲已到期。';
    if (action === 'close') {
        if (user.id !== game.host && !isAdmin) return '只限主持人或管理員結束遊戲。';
        rooms.delete(key);
        return '遊戲已結束。';
    }
    if (action === 'join') {
        if (game.started || game.players.size >= 10) return '本局已停止接受加入。';
        game.players.set(user.id, null);
        return '已加入，目前 ' + game.players.size + ' 人。';
    }
    if (action === 'start') {
        if (user.id !== game.host || game.started) return '只限主持人開始一次。';
        if (game.players.size < 3) return '最少需要 3 人。';
        deal(game);
        return '已完成派發，請各人用 .identity me 領取私訊。';
    }
    if (action !== 'me' || !game.started || !game.players.has(user.id)) return '請先加入並等候開始。';
    try {
        await user.send({ content: '頻道 <#' + message.channelId + '> 的秘密牌是「' + game.players.get(user.id) + '」', allowedMentions: { parse: [] } });
        return '已私訊你的牌。';
    } catch {
        return '未能私訊，請開啟私訊後再用 .identity me。';
    }
}

module.exports = { playIdentity };
