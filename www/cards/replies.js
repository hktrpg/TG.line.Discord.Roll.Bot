'use strict';

const candle = require('../../modules/misc/candleDays');
const { replayCharacterAction } = require('../../modules/www/character-action-router');

function deliverCard(job, result) {
    const rt = job.replyTarget || {};
    const socket = rt.socket;
    const rply = result?.rplyVal || result;
    const characterResult = result?.characterResult;
    const text = rply?.text || '';
    if (result?._deferDropped && socket?.connected) {
        socket.emit(rt.eventName || 'rolling', text);
        return;
    }
    if (!socket || !text || !characterResult) {
        if (!socket?.connected) throw new Error('WWW socket gone');
        return;
    }
    let out = `${characterResult.characterReRollName}：\n${text}`;
    if (rt.includeCandle) out += candle.checker();
    socket.emit(rt.eventName || 'rolling', out);
}

module.exports = { deliverCard, replayCharacterAction };
