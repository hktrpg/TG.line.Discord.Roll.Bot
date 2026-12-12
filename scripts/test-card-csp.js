'use strict';

// Isolated browser check. Never load .env, send credentials or contact a real platform.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const helmet = require('helmet');
const puppeteer = require('puppeteer');
const { Server } = require('socket.io');
const directives = require('../modules/config/csp');
const { sendCardPage, sendCardScript } = require('../modules/www/card-page');

async function checkPage(browser, url, isPublic, counts) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(8000);
    try {
        await page.setRequestInterception(true);
        page.on('request', req => {
            if (new URL(req.url()).origin === url) return req.continue();
            if (req.url() === 'https://code.jquery.com/jquery-3.7.1.min.js') {
                return req.respond({
                    contentType: 'application/javascript',
                    headers: { 'access-control-allow-origin': '*' },
                    body: fs.readFileSync(require.resolve('jquery/dist/jquery.min.js'))
                });
            }
            return req.abort();
        });
        await page.evaluateOnNewDocument(() => {
            globalThis.authResponses = 0;
            globalThis.evalViolations = [];
            globalThis.rollReplies = [];
            globalThis.addEventListener('authStateChanged', () => globalThis.authResponses++);
            document.addEventListener('securitypolicyviolation', e => {
                if (e.blockedURI === 'eval') globalThis.evalViolations.push(e.effectiveDirective);
            });
        });
        const response = await page.goto(url + (isPublic ? '/publiccard' : '/card'));
        assert.doesNotMatch(response.headers()['content-security-policy'], /unsafe-eval/);
        await page.waitForFunction(() => globalThis.cardManager?.getCard() && globalThis.cardManager.getCardList());
        await page.evaluate(() => {
            globalThis.uiManager.showAlert = result => globalThis.rollReplies.push(result);
        });
        const login = async count => {
            if (isPublic) return;
            await page.evaluate(() => {
                document.querySelector('#userName').value = 'fixture';
                document.querySelector('#userPassword_id').value = 'fixture';
                globalThis.authManager.login();
            });
            await page.waitForFunction(n => globalThis.authResponses >= n, {}, count);
        };
        await login(1);
        await page.waitForSelector('.card-picker-grid button[title="Mira"]');
        assert.equal(await page.$eval('#array-cardList input', el => el.placeholder), 'Find card');
        await page.evaluate(() => {
            globalThis.socketManager.disconnect();
            globalThis.socketManager.reconnect();
        });
        await page.waitForFunction(() => globalThis.socketManager.getSocket().connected);
        await login(2);
        await page.$eval('.card-picker-grid button[title="Mira"]', button => button.click());
        await page.waitForSelector('.rolls-section .dice-roll-button');
        assert.match(await page.$eval('.character-name', el => el.textContent), /Mira/);
        await page.$eval('.rolls-section .dice-roll-button', button => button.click());
        await page.waitForFunction(() => globalThis.rollReplies.length > 0);
        await delay(200); // allow duplicate event handlers to surface
        assert.deepEqual(await page.evaluate(() => globalThis.evalViolations), []);
        assert.deepEqual(await page.evaluate(() => globalThis.rollReplies), ['roll-ok']);
        assert.equal(await page.evaluate(() => globalThis.authResponses), isPublic ? 0 : 2);
        assert.deepEqual(counts, isPublic
            ? { getPublicListInfo: 1, publicRolling: 1 } : { getListInfo: 2, rolling: 1 });
        assert.deepEqual(errors, []);
        console.log((isPublic ? 'Public' : 'Private') + ' card passed with no eval violations', counts);
    } catch (error) {
        console.error('Card test failed', { isPublic, errors, counts });
        throw error;
    } finally {
        await page.close();
    }
}

async function main() {
    const app = express();
    app.use(helmet({ contentSecurityPolicy: { directives } }));
    app.get('/card', (req, res, next) => sendCardPage(req, res, next, false));
    app.get('/publiccard', (req, res, next) => sendCardPage(req, res, next, true));
    app.get('/common/card-render.js', sendCardScript);
    app.get('/api/www-i18n', (req, res) => res.json({
        locale: 'en', strings: { 'www.views.search_card_placeholder': 'Find card' }
    }));
    // Replace only the site header and Bootstrap modal animations.
    app.get('/common/site-chrome.js', (req, res) => {
        res.type('application/javascript').send('globalThis.loadSiteChromeWithI18n=()=>{};$.fn.modal=function(){return this};');
    });
    app.get('/common/characterCardModals.html', (req, res, next) => setTimeout(next, 450));
    app.use(express.static(path.resolve(__dirname, '../views')));
    const server = http.createServer(app);
    const io = new Server(server);
    let counts;
    io.on('connection', socket => {
        for (const event of ['getListInfo', 'getPublicListInfo', 'rolling', 'publicRolling']) {
            socket.on(event, () => {
                counts[event] = (counts[event] || 0) + 1;
                socket.emit(event, /rolling/i.test(event) ? 'roll-ok' : {
                    temp: [{ _id: 'fixture', name: 'Mira', roll: [{ name: 'Test', itemA: '1d6' }], notes: [], state: [] }],
                    id: []
                });
            });
        }
    });
    let browser;
    try {
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const url = 'http://127.0.0.1:' + server.address().port;
        browser = await puppeteer.launch({ headless: true, args: ['--disable-background-networking'] });
        for (const isPublic of [true, false]) {
            counts = {};
            await checkPage(browser, url, isPublic, counts);
        }
    } finally {
        await browser?.close();
        await io.close();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
