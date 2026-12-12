'use strict';

const { once } = require('node:events');
const vm = require('node:vm');
const express = require('express');
const helmet = require('helmet');
const directives = require('../modules/config/csp');
const { sendCardPage, sendCardScript } = require('../modules/www/card-page');

describe('character card render bundle and CSP', () => {
    let server;
    let origin;
    beforeAll(async () => {
        const app = express();
        app.use(helmet({ contentSecurityPolicy: { directives } }));
        app.get('/card', (req, res, next) => sendCardPage(req, res, next, false));
        app.get('/publiccard', (req, res, next) => sendCardPage(req, res, next, true));
        app.get('/common/card-render.js', sendCardScript);
        app.get('/other', (req, res) => res.send('other'));
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        origin = 'http://127.0.0.1:' + server.address().port;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
    });

    test.each(['/card', '/publiccard'])('%s uses precompiled views without eval', async route => {
        const response = await fetch(origin + route);
        expect(response.status).toBe(200);
        const csp = response.headers.get('content-security-policy');
        expect(csp).toContain("script-src 'self'");
        expect(csp).not.toContain("'unsafe-eval'");
        const html = await response.text();
        expect(html).toContain('src="/common/card-render.js"');
        expect(html).not.toContain('vue.global.prod.js');
        const other = await fetch(origin + '/other');
        expect(other.headers.get('content-security-policy')).toContain("'unsafe-eval'");
        await other.text();
    });

    test('render functions load without dynamic code generation and ignore request parameters', async () => {
        const url = origin + '/common/card-render.js';
        const script = await fetch(url);
        expect(script.headers.get('content-type')).toContain('javascript');
        const code = await script.text();
        const repeated = await fetch(url + '?name=other');
        expect(await repeated.text()).toBe(code);
        const context = { window: {} };
        vm.runInNewContext(code, context, { contextCodeGeneration: { strings: false, wasm: false } });
        expect(context.window.cardViews.card).toEqual(expect.any(Function));
        expect(context.window.cardViews.list).toEqual(expect.any(Function));
    });
});
