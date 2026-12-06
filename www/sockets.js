'use strict';

const { Server: SocketIoServer } = require('socket.io');
const { i18n } = require('./locale');

function attachSockets(server, enabled) {
    const active = enabled.filter(feature => feature.startSockets);
    const io = server && active.length > 0 ? new SocketIoServer(server, {
        cors: {
            origin: [
                'https://hktrpg.com',
                'https://www.hktrpg.com',
                'http://localhost:20721',
                'http://127.0.0.1:20721',
                /\.hktrpg\.com$/
            ],
            methods: ['GET', 'POST'],
            credentials: true
        }
    }) : undefined;
    const handlers = [];
    for (const feature of active) {
        const transport = feature.startTransport?.();
        if (io) handlers.push(feature.startSockets(io, transport));
    }
    if (!io) return;

    io.use((socket, next) => {
        // Origin 驗證
        const origin = socket.handshake.headers.origin;
        if (origin) {
            const allowedOrigins = [
                'https://hktrpg.com',
                'https://www.hktrpg.com',
                'http://localhost:20721',  // 開發環境
                'http://127.0.0.1:20721'   // 本機IP開發環境
            ];

            const isAllowed = allowedOrigins.includes(origin) ||
                origin.match(/^https?:\/\/.*\.hktrpg\.com$/);

            if (!isAllowed) {
                console.warn('[Web Server] 🔒 Rejected connection from invalid origin:', origin);
                return next(new Error('Invalid origin'));
            }
        }

        next();
    });

    io.on('connection', async (socket) => {
        try {
            await i18n.init();
        } catch (error) {
            console.error('[Web Server] i18n init failed:', error.message);
        }
        socket._hktrpgLocale = i18n.normalizeLocale(
            socket.handshake.query?.lang || socket.handshake.headers?.['accept-language']?.split(',')[0]
        );
        await Promise.all(handlers.map(handler => handler.connect(socket)));
        for (const handler of handlers) handler.ready?.(socket);
    });
    const deferQueue = require('../modules/roll-worker/defer-queue');
    const deliveries = Object.assign({}, ...handlers.map(handler => handler.deliveries));
    const replay = handlers.find(handler => handler.replayCharacterAction)?.replayCharacterAction;
    if (replay) deferQueue.setCharacterReplayFn(replay);
    deferQueue.registerDeliverer('WWW', async (job, result) => {
        const target = job.replyTarget || {};
        const character = target.kind === 'characterAction' || job.jobType === 'characterAction';
        const key = character ? target.eventName || 'rolling' : 'chat';
        if (Object.hasOwn(deliveries, key)) await deliveries[key](job, result);
    });
    return io;
}

module.exports = { attachSockets };
