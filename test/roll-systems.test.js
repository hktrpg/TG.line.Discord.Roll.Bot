'use strict';

const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { registerRollSystems } = require('../modules/www/roll-systems.js');

jest.mock('../roll/code.js', () => ({
    webCommand: false, discordCommand: [{}], gameName: jest.fn(), getHelpMessage: jest.fn()
}));
jest.mock('../roll/2-coc.js', () => ({
    discordCommand: [{ data: { toJSON: () => ({ name: 'cc', description: 'check' }) }, execute: jest.fn(), internal: 'private' }],
    gameName: ({ locale }) => '【' + locale + '】 cc',
    getHelpMessage: async ({ locale }) => 'help ' + locale
}));

let server, url;
const directory = path.resolve(__dirname, '../roll');
const readDir = fs.readdirSync;

beforeAll(async () => {
    jest.spyOn(fs, 'readdirSync').mockImplementation((dir, ...args) => dir === directory ?
        ['fate.js', '2-coc.js', 'code.js', 'z_internal.js', 'rollbase.js', 'text.txt'] : readDir(dir, ...args));
    const app = express();
    registerRollSystems(app, {
        directory,
        resolveWwwLocale: req => req.query.lang || 'zh-tw',
        rejectIfApiRateLimited: async (req, res) => {
            if (!req.query.limit) return false;
            res.status(429).end();
            return true;
        }
    });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + server.address().port;
});
afterAll(async () => {
    jest.restoreAllMocks();
    await new Promise(resolve => server.close(resolve));
});

test('lists public packs with localized asynchronous help and actual Fate metadata', async () => {
    const response = await fetch(url + '/roll/systems?lang=en');
    const { systems } = await response.json();
    expect(systems).toEqual([
        { name: 'fate', displayName: expect.any(String), helpMessage: expect.any(String) },
        { name: '2-coc', displayName: 'en', helpMessage: 'help en' }
    ]);
});

test('returns the original data shape without executors or private fields', async () => {
    const response = await fetch(url + '/roll/2-coc/commands');
    const body = await response.json();
    expect(body).toEqual({ system: '2-coc', commands: [{ data: expect.objectContaining({ name: 'cc' }) }] });
    expect(require('../roll/2-coc.js').discordCommand[0].execute).not.toHaveBeenCalled();
    const fate = await fetch(url + '/roll/fate/commands');
    expect(await fate.json()).toMatchObject({ system: 'fate', commands: [{ data: { name: '4df' } }] });
});

test.each(['code', 'z_internal', 'rollbase', 'fate.js', '..%2Ffate', '..%5Cfate', 'unknown'])('rejects %s', async name => {
    const response = await fetch(url + '/roll/' + name + '/commands');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'system_not_found_or_no_discordCommand' });
});

test.each(['systems', 'fate/commands'])('honours the shared rate limit on %s', async route => {
    const response = await fetch(url + '/roll/' + route + '?limit=1');
    expect(response.status).toBe(429);
});
