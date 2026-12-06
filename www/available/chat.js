'use strict';

module.exports = {
    hosts: ['rollbot', 'rollbot2'],
    view: 'index.html',
    defaultRoot: true,
    fallback: '/:xx',
    mount(www) {
        require('../chat/commands').mount(www);
    },
    startSockets(io) {
        return require('../chat/sockets').start(io);
    }
};
