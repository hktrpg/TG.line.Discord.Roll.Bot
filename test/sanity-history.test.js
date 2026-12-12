'use strict';

jest.mock('../modules/db/schema.js', () => ({}));
jest.mock('../modules/db/watchdog.js', () => ({ isDbOnline: () => true }));
jest.mock('../modules/chat/check.js', () => ({}));
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createSanityModel } = require('../modules/db/sanity-model');
const schema = require('../modules/db/schema');
const base = require('../roll/rollbase');
const { rollDiceCommand } = require('../roll/sanity');

let mongo, db;
const run = async (input, extras = {}) => {
    const result = await rollDiceCommand({
        mainMsg: ['.san', ...input.split(' ')], botname: 'Discord', groupid: 'g', channelid: 'c',
        userid: 'u', locale: 'en', ...extras
    });
    return result.text;
};

beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await mongoose.createConnection(mongo.getUri(), { runtimeAdapters: { os: require('node:os') } }).asPromise();
    schema.sanityRecord = createSanityModel(db);
    await schema.sanityRecord.init();
}, 60_000);
afterEach(async () => {
    jest.restoreAllMocks();
    await schema.sanityRecord.deleteMany({});
});
afterAll(async () => {
    await db?.close();
    await mongo?.stop();
});

test('channel overrides are isolated by owner, platform and group', async () => {
    expect(await run('set 65 Mira')).toContain('Group · Mira · SAN 65');
    await run('setChannel 35 Mira');
    expect(await run('show')).toContain('Channel · Mira · SAN 35');
    expect(await run('show', { channelid: 'other' })).toContain('Group · Mira · SAN 65');
    expect(await run('show', { groupid: 'other' })).toContain('No SAN');
    expect(await run('show Mira', { botname: 'Telegram' })).toContain('No SAN');
    expect(await run('show', { userid: 'other' })).toContain('No SAN');
    expect(await run('show Mira', { userid: 'other' })).toContain('SAN 35');
    expect(await run('show', { userid: 'other', sanityReplyId: 'u' })).toContain('SAN 35');
    expect(await run('show', { sanityReplyId: '' })).toContain('No SAN');
    expect(await run('show', { groupid: '' })).toContain('Use this in a group');
});

test('checks use actual .sc rules, apply once and keep the newest 20', async () => {
    const dice = jest.spyOn(base, 'Dice').mockReturnValue(1);
    await run('set 60');
    await run('1/1d6');
    expect(await run('show')).toContain('60 → 59');
    dice.mockReturnValueOnce(90);
    await run('0/2');
    expect(await run('show')).toContain('59 → 57');
    dice.mockReturnValueOnce(100);
    await run('0/1d6+1');
    expect(await run('show')).toContain('57 → 50');
    for (let i = 0; i < 20; i++) await run('0/1');
    const result = await run('show');
    expect(result.split('\n')).toHaveLength(21);
    expect(result).not.toContain('1d6');
    expect(result).toContain('SAN 50');
    expect(dice).toHaveBeenCalledTimes(23);
});

test('manual adjustments reject invalid values and never change another user', async () => {
    await run('set 42 Ada');
    expect(await run('+3')).toBe('SAN 42 → 45');
    expect(await run('-4')).toBe('SAN 45 → 41');
    expect(await run('-42')).toContain('0 and 100');
    await run('set 110');
    await run('0/999d100');
    await run('setChannel 1', { channelid: '' });
    await run('-1', { userid: 'x', sanityReplyId: 'u' });
    expect(await run('show')).toBe('Group · Ada · SAN 41');
    await run('set 55 Ada', { userid: 'x' });
    expect(await run('show Ada')).toContain('Multiple records');
});

test('a conflicting revision cannot overwrite the more recent change', async () => {
    await run('set 55');
    const realUpdate = schema.sanityRecord.updateOne.bind(schema.sanityRecord);
    jest.spyOn(schema.sanityRecord, 'updateOne').mockImplementationOnce(async (filter, update, options) => {
        await realUpdate(filter, { $inc: { revision: 1, value: 3 } });
        return realUpdate(filter, update, options);
    });
    expect(await run('0/2')).toContain('not saved');
    expect(await run('show')).toBe('Group · SAN 58');
});
