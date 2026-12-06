'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const favicon = require('serve-favicon');
const { i18n, resolveWwwLocale, buildWwwI18nBundle } = require('./locale');
const { navigationPage } = require('./navigation');
const { checkRateLimit } = require('./limits');

function mountSharedRoutes(www, disabled) {
    www.get('*/favicon.ico', async (req, res) => {
        if (await checkRateLimit('api', req.ip)) {
            res.status(429).end();
            return;
        }
        res.sendFile(path.join(process.cwd(), 'views/image', 'favicon.ico'));
    });
    www.use(favicon(path.join(process.cwd(), 'views/image', 'favicon.ico')));
    www.use('/image', express.static(path.join(process.cwd(), 'views/image'), {
        maxAge: '7d'
    }));

    www.get('/api/www-i18n', async (req, res) => {
        try {
            await i18n.init();
            res.json(buildWwwI18nBundle(resolveWwwLocale(req)));
        } catch (error) {
            console.error('[Web Server] www-i18n bundle error:', error.message);
            res.status(500).json({ locale: i18n.DEFAULT_LOCALE, strings: {}, fallback: {} });
        }
    });

    async function sendWwwLocaleHead(req, res) {
        if (await checkRateLimit('api', req.ip)) {
            res.status(429).end();
            return;
        }
        try {
            const headPath = path.join(process.cwd(), 'views', 'common', 'www-locale-head.js');
            const body = fs.readFileSync(headPath, 'utf8');
            const payload = {
                defaultLocale: i18n.DEFAULT_LOCALE,
                supported: i18n.SUPPORTED_LOCALES,
                definitions: i18n.LOCALE_DEFINITIONS
            };
            res.type('application/javascript');
            res.send(`window.HKTRPG_LOCALES=${JSON.stringify(payload)};\n${body}`);
        } catch (error) {
            console.error('[Web Server] www-locale-head inject error:', error.message);
            res.status(500).type('application/javascript').send('/* www-locale-head failed to load */');
        }
    }
    www.get('/common/www-locale-head.js', sendWwwLocaleHead);
    www.get('/:path/common/www-locale-head.js', sendWwwLocaleHead);

    if (disabled.size > 0) {
        const header = navigationPage('includes/header.html', disabled, true);
        www.get(['/includes/header.html', '/:path/includes/header.html'], async (req, res) => {
            if (await checkRateLimit('api', req.ip)) return res.status(429).end();
            header(req, res);
        });
    }

    // Mount each alias separately. A room can itself be called 'css' or 'scripts';
    // the nested mount must get the first chance to serve that room's asset.
    function mountStatic(route, directory) {
        www.use(route, async (req, res, next) => {
            if (await checkRateLimit('api', req.ip)) return res.status(429).end();
            next();
        }, express.static(path.join(process.cwd(), 'views', directory)));
    }
    mountStatic('/:path/css/', 'css');
    mountStatic('/css/', 'css');
    mountStatic('/:path/includes/', 'includes');
    mountStatic('/:path/scripts/', 'scripts');
    mountStatic('/includes/', 'includes');
    mountStatic('/scripts/', 'scripts');
    mountStatic('/:path/common/', 'common');
    mountStatic('/common/', 'common');
}

module.exports = { mountSharedRoutes };
