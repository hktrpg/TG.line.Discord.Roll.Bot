'use strict';

const os = require('node:os');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { saveName, listNames } = require('../modules/db/myname-serials');
jest.mock('../modules/db/schema', () => ({}));
jest.mock('../modules/db/connector', () => ({}));
const records = require('../modules/db/records');

jest.setTimeout(60_000);
let mongo;
let db;
let names;
beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await mongoose.createConnection(mongo.getUri(), { runtimeAdapters: { os } }).asPromise();
    names = db.model('TestName', new mongoose.Schema({ userID: String, name: String, serial: Number, imageLink: String, shortName: String }));
});
afterAll(async () => {
    if (db) await db.close();
    if (mongo) await mongo.stop();
});

test('repairs legacy collisions before building the unique index and serializes competing allocations', async () => {
    await names.create([
        { userID: 'u', name: 'one', serial: 1 }, { userID: 'u', name: 'duplicate', serial: 1 },
        { userID: 'u', name: 'old' }, { userID: 'u', name: 'four', serial: 4 },
    ]);
    const existing = await listNames(names, 'u');
    expect(existing.map(row => row.serial)).toEqual([1, 2, 3, 4]);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => saveName(names, 'u', { name: 'role' + i }, 8)));
    expect(results.filter(Boolean)).toHaveLength(4);
    const rows = await listNames(names, 'u');
    expect(rows.map(row => row.serial).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const updated = await saveName(names, 'u', { name: 'four', shortName: 'updated' }, 8);
    expect(updated.serial).toBe(4);
    await expect(names.create({ userID: 'u', name: 'collision', serial: 4 })).rejects.toMatchObject({ code: 11_000 });
});

test('retains legacy string numbers and reserves typed numeric owners before filling gaps', async () => {
    await names.collection.insertMany([
        { name: 'missing' }, { name: 'two', serial: '2' }, { name: 'another-two', serial: '02' },
        { name: 'claim', serial: '4' }, { name: 'owner', serial: 4 }, { name: 'bad', serial: 'NaN' },
    ].map(row => ({ ...row, userID: 'legacy' })));
    const rows = await listNames(names, 'legacy');
    expect(rows.map(row => row.serial)).toEqual([1, 2, 3, 5, 4, 6]);
    const reloaded = await listNames(names, 'legacy');
    expect(reloaded.map(row => row.serial)).toEqual(rows.map(row => row.serial));
});

test('keeps exactly the newest 100 IDs at identical timestamps, including simultaneous cleaners', async () => {
    const room = db.model('TestRoom', new mongoose.Schema({ roomNumber: String, time: Date }));
    const time = new Date();
    const rows = await room.insertMany(Array.from({ length: 101 }, () => ({ roomNumber: 'a', time })));
    await room.create({ roomNumber: 'b', time });
    const oldModel = records.ChatRoomModel;
    records.ChatRoomModel = room;
    try {
        await Promise.all([records.pruneChatRoom('a'), records.pruneChatRoom('a')]);
        expect(await room.countDocuments({ roomNumber: 'a' })).toBe(100);
        expect(await room.findById(rows[0]._id)).toBeNull();
        expect(await room.countDocuments({ roomNumber: 'b' })).toBe(1);
    } finally {
        records.ChatRoomModel = oldModel;
    }
});
