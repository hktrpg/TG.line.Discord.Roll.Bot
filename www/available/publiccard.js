'use strict';

module.exports = {
    path: '/publiccard',
    view: 'characterCardPublic.html',
    hosts: ['publiccard', 'publiccard2'],
    limit: 'card',
    startSockets() {
        const { connect } = require('../cards/public-socket');
        const { deliverCard, replayCharacterAction } = require('../cards/replies');
        return {
            connect,
            deliveries: { publicRolling: deliverCard },
            replayCharacterAction
        };
    }
};
