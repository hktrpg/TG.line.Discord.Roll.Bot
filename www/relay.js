'use strict';

const { isEnvEnabled } = require('../utils/env-flag');

function startRelay() {
    const wsPort = Number(process.env.WWW_WS_PORT) || 53_589;
    const wsAllowNonLocal = String(process.env.WWW_WS_ALLOW_NON_LOCAL || '').toLowerCase() === 'true';
    const relay = {};
    if (isEnvEnabled('MASTER')) {
        const WebSocket = require('ws');
        const {
            getWwwWsToken,
            isValidRelayToken,
            normalizeBotname,
            assertRelayAuthForDeploy,
        } = require('../modules/www/ws-relay-auth.js');
        const relayDeploy = assertRelayAuthForDeploy(wsAllowNonLocal);
        if (!relayDeploy.ok) {
            console.error(`[www] ${relayDeploy.error} — WebSocket relay not started`);
        }
        const relayTokenConfigured = Boolean(getWwwWsToken());
        if (!relayTokenConfigured && relayDeploy.ok) {
            console.warn('[www] WWW_WS_TOKEN / ROLL_WORKER_TOKEN unset — relay auth disabled (loopback only)');
        }
        if (relayDeploy.ok) {
            const wss = new WebSocket.Server({
                port: wsPort,
                verifyClient: (info) => {
                    if (wsAllowNonLocal) {
                        // Token required above via assertRelayAuthForDeploy.
                        return true;
                    }
                    const remote = info.req.socket.remoteAddress;
                    return remote === '::ffff:127.0.0.1' || remote === '127.0.0.1' || remote === '::1';
                }
            });

            wss.on('connection', function connection(ws) {
                ws.relayBotname = null;
                ws.relayAuthed = !relayTokenConfigured;

                ws.on('message', function incoming(message) {
                    try {
                        const text = String(message);
                        try {
                            const obj = JSON.parse(text);
                            if (obj && obj.type === 'register' && obj.botname) {
                                if (relayTokenConfigured && !isValidRelayToken(obj.token)) {
                                    console.warn('[www] relay register rejected (bad token)');
                                    ws.close();
                                    return;
                                }
                                ws.relayBotname = normalizeBotname(obj.botname);
                                ws.relayAuthed = true;
                                return;
                            }
                        } catch {
                            // legacy plain-text handshake: "connected To core-www from Discord!"
                            if (text.startsWith('connected To core-www')) {
                                if (relayTokenConfigured) {
                                    // Token required — ignore legacy handshake until JSON register
                                    return;
                                }
                                const match = text.match(/from\s+(\w+)/i);
                                if (match) {
                                    ws.relayBotname = normalizeBotname(match[1]);
                                    ws.relayAuthed = true;
                                }
                                return;
                            }
                        }
                        if (!text.startsWith('connected To core-www')) {
                            console.log('[www] received: %s', text.slice(0, 200));
                        }
                    } catch (error) {
                        console.error('[Web Server] WebSocket message error:', error);
                    }
                });

                // Route by registered botname — never fan-out every payload to all clients (M37).
                relay.sendTo = function (params) {
                    const botname = normalizeBotname(params?.target?.botname);
                    if (!botname) return;
                    const payload = JSON.stringify({
                        botname,
                        token: getWwwWsToken() || undefined,
                        message: params
                    });

                    for (const client of wss.clients) {
                        if (client.readyState !== WebSocket.OPEN) continue;
                        if (!client.relayAuthed) continue;
                        if (client.relayBotname && client.relayBotname !== botname) continue;
                        client.send(payload);
                    }
                };
            });
        }
    }
    return relay;
}

module.exports = { startRelay };
