'use strict';

if (!process.env.mongoURL) return;

const { loadFeatures } = require('../www/features');
const { createApp } = require('../www/app');
const { createWebServer } = require('../www/server');
const { attachSockets } = require('../www/sockets');

const features = loadFeatures();
const enabled = features.filter(feature => feature.enabled);
const app = createApp(features);
const server = createWebServer(app);
attachSockets(server, enabled);

console.log('[www] Enabled features: ' + (enabled.map(feature => feature.name).join(', ') || '(none)'));
if (server) {
    const port = process.env.WWWPORT || 20_721;
    server.listen(port, () => console.log('[www] Listening on port ' + port));
}
process.on('uncaughtException', (warning) => {
    console.error('[Web Server] Uncaught exception:', warning);
    console.warn('[Web Server] Error name:', warning.name);
    console.warn('[Web Server] Error message:', warning.message);
});

module.exports = { app };
