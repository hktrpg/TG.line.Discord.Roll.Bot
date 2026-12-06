'use strict';

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cspConfig = require('../modules/config/csp');
const { checkRateLimit } = require('./limits');
const { navigationPage } = require('./navigation');
const { mountSharedRoutes } = require('./shared-routes');

function limited(handler, limit = 'api') {
    return async (req, res) => {
        if (await checkRateLimit(limit, req.ip)) return res.status(429).end();
        return handler(req, res);
    };
}

function servePage(view) {
    return (req, res) => res.sendFile(path.join(process.cwd(), 'views', view));
}

function notFound(req, res) {
    res.sendStatus(404);
}

function createApp(features) {
    const www = express();
    const enabled = features.filter(feature => feature.enabled);
    www.use(helmet({
        contentSecurityPolicy: {
            directives: cspConfig
        }
    }));
    www.use(cors({
        origin: /\.hktrpg\.com$/, // Accepts all subdomains of hktrpg.com
        methods: ['GET', 'POST', 'PUT', 'PATCH'],
        allowedHeaders: [
            'Content-Type',
            'Authorization',
            'x-line-signature'
        ],
        credentials: true,
        maxAge: 86_400,
        optionsSuccessStatus: 200
    }));

    // Theater owns its JSON and JPEG parsers. LINE verifies the raw POST body.
    for (const feature of enabled) feature.beforeJson?.(www);
    www.use((req, res, next) => {
        if (req.method === 'POST' && req.headers['x-line-signature']) {
            return next();
        }
        express.json({ limit: '100kb' })(req, res, next);
    });
    const disabled = new Set(features.filter(feature => !feature.enabled).map(feature => feature.name));
    mountSharedRoutes(www, disabled);

    const roots = new Map();
    let defaultRoot = notFound;
    for (const feature of features) {
        let page = notFound;
        if (feature.enabled && feature.view) {
            page = feature.navigation ? navigationPage(feature.view, disabled) : servePage(feature.view);
        }
        const root = feature.enabled && feature.root ? feature.root : page;
        for (const host of feature.hosts || []) roots.set(host, root);
        if (feature.defaultRoot) defaultRoot = root;

        if (feature.path) {
            www.get(feature.path, feature.enabled ? limited(page, feature.limit) : notFound);
        }
        if (feature.enabled) feature.mount?.(www);
        else if (feature.reserved) www.get(feature.reserved, notFound);
    }
    www.get('/', limited((req, res) => {
        const host = (req.headers.host || '').split(':')[0].toLowerCase();
        const prefix = host.includes('.') ? host.split('.')[0] : '';
        return (roots.get(prefix) || defaultRoot)(req, res);
    }));
    // Old export links precede room names. Reserved disabled pages win over both.
    for (const feature of features) feature.mountLegacy?.(www, feature.enabled);
    for (const feature of enabled) {
        if (feature.fallback) www.get(feature.fallback, limited(servePage(feature.view)));
    }
    return www;
}

module.exports = { createApp };
