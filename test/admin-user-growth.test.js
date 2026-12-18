'use strict';
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { readUserGrowth, userGrowthLines } = require('../modules/runtime/user-growth');
const month = { start: new Date('2026-12-01T00:00:00+08:00'), end: new Date('2026-12-31T23:59:59.999+08:00') };
const now = new Date('2027-01-02T08:00:00+08:00');
const t = (key, params) => params?.count ?? key.replace('admin.state_report.users_', '');

let db, server, model;
beforeAll(async () => {
    server = await MongoMemoryServer.create();
    db = await mongoose.createConnection(server.getUri(), { runtimeAdapters: { os: require('node:os') } }).asPromise();
    model = db.model('firstTimeMessage', new mongoose.Schema({ userID: String, botname: String }));
}, 60_000);
afterAll(async () => { await db?.close(); await server?.stop(); });
beforeEach(async () => { await model.deleteMany({}); });
test('counts unique platform accounts at HK month boundaries including December rollover', async () => {
    const rows = [
        ['a', 'Line', '2026-11-30T15:59:59Z'], ['a', ' LINE ', '2027-01-01T00:00:00Z'],
        ['b', 'LINE', '2026-11-30T16:00:00Z'], ['c', 'Line', '2026-12-31T15:59:59Z'],
        ['a', 'Telegram', '2026-12-31T16:00:00Z'], ['d', 'Line', '2027-01-02T00:00:01Z'],
    ].map(([userID, botname, when]) => ({ userID, botname,
        _id: mongoose.Types.ObjectId.createFromTime(Date.parse(when) / 1000) }));
    await model.insertMany(rows);
    const lines = userGrowthLines(await readUserGrowth(model, month, now), t);
    expect(lines[0]).toBe('4');
    expect(lines[3]).toBe('4 (+1, +33.33%) / 3 (+2, +200.00%)');
    expect(lines[4]).toBe('LINE 3 (+0, +0.00%) / 3 (+2, +200.00%)');
    expect(lines[5]).toBe('Telegram 1 (+1, —) / 0 (+0, —)');
});
test('unknown dates preserve counts but suppress calendar estimates', async () => {
    await model.collection.insertOne({ _id: 'legacy', botname: 'Discord', userID: 'old' });
    const lines = userGrowthLines(await readUserGrowth(model, month, now), t);
    expect(lines[3]).toBe('1 · missing_dates');
    expect(lines).toContain('Discord 1 · missing_dates');
});
test('an unavailable database is distinct from an empty one', async () => {
    expect(userGrowthLines(await readUserGrowth(null, month), t)).toEqual(['unavailable']);
    expect(userGrowthLines([], t)[0]).toBe('0');
});
