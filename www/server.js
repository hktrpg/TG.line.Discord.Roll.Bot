'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

const privateKey = (process.env.KEY_PRIKEY) ? process.env.KEY_PRIKEY : null;
const certificate = (process.env.KEY_CERT) ? process.env.KEY_CERT : null;
const ca = (process.env.KEY_CA) ? process.env.KEY_CA : null;

const initSSL = () => {
    if (!privateKey) return {};
    try {
        return {
            key: privateKey ? fs.readFileSync(privateKey) : null,
            cert: certificate ? fs.readFileSync(certificate) : null,
            ca: ca ? fs.readFileSync(ca) : null
        };
    } catch (error) {
        console.error('[Web Server] SSL key reading error:', error.message);
        return {};
    }
};

function createWebServer(www) {
    if (!process.env.CREATEWEB) return;
    const options = initSSL();
    const server = options.key
        ? https.createServer(options, www)
        : http.createServer(www);

    // Ensure malformed requests/sockets are closed and not left hanging
    // to avoid double-emitted socket errors from Node's http(s) server.
    server.on('clientError', (err, socket) => {
        // Immediately destroy the socket to prevent double error emission
        // Do not attempt to send responses when handling clientError
        try {
            if (socket && !socket.destroyed) {
                // Don't pass the error to destroy() if socket is already errored
                socket.destroy();
            }
        } catch (error) {
            // Log the destruction error but don't re-throw
            console.error('[Web Server] Error destroying socket in clientError handler:', error.message);
        }
    });

    // For HTTPS servers, also proactively destroy on TLS handshake errors
    server.on('tlsClientError', (err, socket) => {
        try {
            if (socket && !socket.destroyed) {
                // Don't pass the error to destroy() if socket is already errored
                socket.destroy();
            }
        } catch (error) {
            // Log the destruction error but don't re-throw
            console.error('[Web Server] Error destroying socket in tlsClientError handler:', error.message);
        }
    });

    return server;
}

module.exports = { createWebServer };
