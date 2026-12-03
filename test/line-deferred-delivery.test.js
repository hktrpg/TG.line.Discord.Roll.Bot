'use strict';

const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const crypto = require('node:crypto');

const user = 'U' + '1'.repeat(32);
const gm = 'U' + '2'.repeat(32);
const other = 'U' + '3'.repeat(32);
const group = 'C' + '4'.repeat(32);

async function lineCommand(command) {
    const state = { gms: [{ userid: gm, displayname: 'GM' }] };
    const push = jest.fn().mockResolvedValue({});
    const client = { pushMessage: push, getGroupMemberProfile: async () => ({ displayName: 'Player' }), getGroupSummary: async () => ({}) };
    let webhook;
    let deliver;
    let job;
    const app = { use() {}, on() {}, post(_path, _auth, handler) { webhook = handler; } };
    const getGms = async () => {
        if (state.error) throw state.error;
        return state.gms;
    };
    const dependencies = {
        fs: {}, https: {}, http: { createServer: () => ({ on() {}, listen() {} }) },
        'node:crypto': crypto, '@line/bot-sdk': { middleware: () => {}, messagingApi: { MessagingApiClient: class { constructor() { Object.assign(this, client); } } } },
        '../modules/misc/candleDays.js': {}, '../modules/runtime/schedule': {}, './analytics': {}, './chat/logs': {}, './chat/level': {}, './chat/getRoll': {},
        './chat/message': {}, './core-www.js': { app },
        './i18n/i18n.js': { resolveLocale: async () => 'en', createTranslator: () => key => key },
        './roll-worker/parse-router': {
            shouldSkipLocalFindRollList: () => true,
            parseInput: async (params, { replyTarget }) => { job = { params, replyTarget }; return { deferred: true }; },
        },
        './roll-worker/defer-queue': { registerDeliverer(_name, callback) { deliver = callback; } },
        './roll-worker/dark-rolling': { getGroupGms: getGms, getCurrentGroupGms: getGms },
    };
    const filename = require.resolve('../modules/core-Line');
    const load = compileFunction(readFileSync(filename, 'utf8'), ['require', 'exports', 'process'], { filename });
    load(key => {
        if (!Object.hasOwn(dependencies, key)) throw new Error('Unexpected dependency ' + key);
        return dependencies[key];
    }, {}, { env: { LINE_CHANNEL_ACCESSTOKEN: 'test', LINE_CHANNEL_SECRET: 'test', mongoURL: 'synthetic' }, on() {} });
    const event = { type: 'message', message: { type: 'text', text: command }, source: { userId: user, groupId: group } };
    await webhook({ body: { events: [event] } }, { json() {} });
    expect(job).toBeDefined();
    return { push, state, send: result => deliver(job, result) };
}

test.each([['dr', [user]], ['ddr', [user, gm]], ['dddr', [gm]]])('deferred %s keeps roll and level in private messages', async (prefix, expected) => {
    const { push, state, send } = await lineCommand(prefix + ' 1d6');
    state.gms.push({ userid: other }, { userid: group });
    await send({ text: 'secret roll', LevelUp: 'secret level' });
    const bodies = push.mock.calls.map(([request]) => request);
    expect(bodies.filter(b => b.messages.some(m => m.text.includes('secret roll'))).map(b => b.to).sort()).toEqual(expected.toSorted());
    expect(bodies.filter(b => b.to === group)).toHaveLength(1);
    expect(bodies.find(b => b.to === group).messages[0].text).not.toContain('secret');
});

test('deferred GM-only roll excludes a revoked GM', async () => {
    const { push, state, send } = await lineCommand('dddr 1d6');
    state.gms = [{ userid: other }];
    await send({ text: 'secret roll' });
    expect(push.mock.calls.map(([b]) => b.to)).toEqual([group]);
    expect(push.mock.calls[0][0].messages[0].text).not.toContain('secret');
});

test('waits for GM membership to be confirmed before sending a deferred GM roll', async () => {
    const { push, state, send } = await lineCommand('dddr 1d6');
    state.error = new Error('database offline');
    await expect(send({ text: 'secret roll' })).rejects.toThrow('database offline');
    expect(push).not.toHaveBeenCalled();
    delete state.error;
    await send({ text: 'secret roll' });
    expect(push.mock.calls.map(([b]) => b.to)).toEqual([group, gm]);
});

test('ordinary rolls go to the group and propagate a failed push', async () => {
    const { push, send } = await lineCommand('1d6');
    push.mockRejectedValueOnce(new Error('try again'));
    await expect(send({ text: 'public roll' })).rejects.toThrow('try again');
    await send({ text: 'public roll' });
    expect(push.mock.calls[1][0]).toEqual({ to: group, messages: [{ type: 'text', text: 'public roll' }] });
    expect(push.mock.calls[1]).toEqual(push.mock.calls[0]);
});

test('a permanent recipient rejection does not retry a blocked DM', async () => {
    const { push, send } = await lineCommand('ddr 1d6');
    push.mockImplementation(async ({ to }) => {
        if (to === gm) throw Object.assign(new Error('blocked'), { status: 403 });
    });
    await send({ text: 'secret roll' });
    await send({ text: 'secret roll' });
    expect(push.mock.calls.map(([b]) => b.to).sort()).toEqual([gm, user, group].toSorted());
});

test('retries only the failed recipient and reuses the original LINE retry key', async () => {
    const { push, send } = await lineCommand('ddr 1d6');
    let retry = false;
    push.mockImplementation(async ({ to }) => {
        if (to === gm) {
            if (!retry) throw new Error('connection lost');
            throw Object.assign(new Error('already accepted'), { status: 409, headers: new Headers({ 'x-line-accepted-request-id': 'first' }) });
        }
    });
    const result = { text: 'first roll' };
    await expect(send(result)).rejects.toThrow('connection lost');
    retry = true;
    await send(result);
    expect(push.mock.calls.filter(([b]) => b.to === group)).toHaveLength(1);
    expect(push.mock.calls.filter(([b]) => b.to === user)).toHaveLength(1);
    const attempts = push.mock.calls.filter(([b]) => b.to === gm);
    expect(attempts).toHaveLength(2);
    expect(attempts[0][1]).toMatch(/^[\da-f-]{36}$/i);
    expect(attempts[1]).toEqual(attempts[0]);
});
