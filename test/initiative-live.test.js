'use strict';
const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Mongoose } = require('mongoose');

const db = new Mongoose();
let server, model, command, dice;
const originalUri = process.env.mongoURL;
beforeAll(async () => {
    server = await MongoMemoryServer.create();
    process.env.mongoURL = server.getUri();
    await db.connect(process.env.mongoURL, { autoIndex: false, runtimeAdapters: { os: require('node:os') } });
    jest.doMock('../modules/db/connector.js', () => ({ mongoose: db }));
    model = require('../modules/db/schema.js').init;
    dice = jest.fn(require('../roll/rollbase.js').rollDiceCommand);
    // This CommonJS module returns early without MongoDB. Babel rejects top-level return.
    const filename = require.resolve('../roll/init.js');
    const load = compileFunction(readFileSync(filename, 'utf8'), ['require', 'module', 'process'], { filename });
    const target = { exports: {} };
    load(name => name === './rollbase' ? { rollDiceCommand: dice } : require(name), target, process);
    command = target.exports.rollDiceCommand;
}, 60_000);
afterAll(async () => {
    if (originalUri === undefined) delete process.env.mongoURL;
    else process.env.mongoURL = originalUri;
    await db.disconnect();
    await server?.stop();
});
beforeEach(async () => { await model.deleteMany({}); });
afterEach(() => jest.restoreAllMocks());

async function run(inputStr, channelid = 'test') {
    const response = await command({
        inputStr, mainMsg: inputStr.split(/\s+/), groupid: 'group', channelid,
        botname: 'Discord', locale: 'en', displayname: 'Rook'
    });
    return response.text;
}
const actor = text => text.split('\n').find(line => line.includes('◀'));

test.each([false, true])('concurrent registrations retain all entries (seeded=%s)', async seeded => {
    if (seeded) await run('.in 5 Fog');
    const names = ['Ada', 'Bee', 'Cam', 'Dia'];
    const replies = await Promise.all(names.map((name, index) => run('.in ' + (index + 10) + ' ' + name)));
    for (const [index, name] of names.entries()) expect(replies[index]).toContain(name);
    const tables = await model.find().lean();
    expect(tables).toHaveLength(1);
    expect(tables[0].list.map(entry => entry.name).sort()).toEqual(seeded ? [...names, 'Fog'] : names);
    await run('.in 18 ada');
    const current = await model.findOne().lean();
    expect(current.list.filter(c => c.name === 'Ada')).toHaveLength(1);
});

test.each(['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA'])('jump matches display order, registration %s', async order => {
    for (const name of order) await run('.in ' + ({ A: 20, B: 15, C: 10 })[name] + ' ' + name);
    await run('.init start');
    for (const name of 'ABC') {
        expect(actor(await run('.init ' + name))).toContain(name + ' - ');
        await run('.initn');
        expect(actor(await run('.init'))).toContain(name + ' - ');
    }
});

test('preserves active identity, status and ties through edits, removal and round wrap', async () => {
    for (const input of ['.in 20 Ada', '.in 15 Bee', '.in 10 Cam', '.init start', '.init next',
        '.init stats Bee cold', '.in remove Ada', '.in 18 Cam', '.in 18 Bee']) await run(input);
    expect(actor(await run('.init'))).toContain('Bee - 18 (cold)');
    await run('.in +2 Cam');
    expect(actor(await run('.in reroll'))).toContain('Bee');
    await run('.in +2 Cam');
    expect(actor(await run('.init'))).toContain('Bee');
    await run('.in remove Bee');
    expect(actor(await run('.init'))).toContain('Cam');
    const afterRemoval = await model.findOne();
    expect(afterRemoval.round).toBe(2);
    await run('.in remove Cam');
    const empty = await model.findOne();
    expect(empty.active).toBe(false);
});

test('a conflicting edit retries the write without rolling again or erasing legacy fields', async () => {
    const old = await model.create({ groupID: 'test', list: [{ name: 'Ada', result: 7, status: 'cold', formula: '7' }] });
    const called = jest.spyOn(model, 'updateOne').mockResolvedValueOnce({ matchedCount: 0 });
    dice.mockClear();
    await run('.in 1d1 Ada');
    expect(dice).toHaveBeenCalledTimes(1);
    expect(called).toHaveBeenCalledTimes(2);
    const updated = await model.findById(old._id);
    expect(updated.list[0].status).toBe('cold');
    expect(updated.list[0].result).toBe(1);
});

test('refuses to select or destroy an arbitrary historical duplicate', async () => {
    await model.create([{ groupID: 'test' }, { groupID: 'test' }]);
    expect(await run('.in clear')).toMatch(/Multiple older initiative/);
    expect(await model.countDocuments()).toBe(2);
});
