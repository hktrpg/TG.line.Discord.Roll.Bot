'use strict';

const path = require('node:path');
const { isEnvEnabled } = require('../../utils/env-flag');
const { checkRateLimit } = require('../limits');

function mount(www) {
    const cardtestEnabled = isEnvEnabled('WWW_CARDTEST');
    www.get('/cardtest', async (req, res) => {
        if (await checkRateLimit('card', req.ip)) {
            res.status(429).end();
            return;
        }
        if (!cardtestEnabled) {
            res.status(404).sendFile(path.join(process.cwd(), 'views/includes/error.html'));
            return;
        }
        res.sendFile(process.cwd() + '/views/cardtest-direct.html');
    });
}

module.exports = {
    path: '/card',
    view: 'characterCard.html',
    hosts: ['card', 'card2'],
    limit: 'card',
    reserved: ['/cardtest'],
    mount,
    startTransport() {
        return require('../relay').startRelay();
    },
    startSockets(io, relay) {
        const { connect } = require('../cards/private-socket');
        const { deliverCard, replayCharacterAction } = require('../cards/replies');
        return {
            connect: socket => connect(socket, relay),
            deliveries: { rolling: deliverCard },
            replayCharacterAction
        };
    }
};
