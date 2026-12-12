'use strict';

const os = require('node:os');
const { MongoClient } = require('mongoose').mongo;
const { MongoMemoryServer } = require('mongodb-memory-server');
const { audit } = require('../scripts/audit-compound-indexes');

test('index audit observes drift and conflicts using read commands only', async () => {
    const mongod = await MongoMemoryServer.create();
    const client = new MongoClient(mongod.getUri('audit_test'), {
        monitorCommands: true, runtimeAdapters: { os }, serverSelectionTimeoutMS: 5000
    });
    try {
        await client.connect();
        const db = client.db();
        const locale = db.collection('botlocales');
        await locale.createIndex({ scope: 1, scopeId: 1 });
        await locale.insertMany([
            { scope: 'user', scopeId: 'private-fixture' }, { scope: 'user', scopeId: 'private-fixture' },
            { scope: 'user', scopeId: 'private-fixture' }, { scope: 'group', scopeId: 'private-fixture' },
            { scope: 'group' }, { scope: 'group', scopeId: null }
        ]);
        const forwarded = db.collection('forwardedmessages');
        await forwarded.createIndex({ userId: 1, fixedId: 1 }, { unique: true });
        await forwarded.createIndex({ sourceMessageId: 1, userId: 1 });
        await db.collection('stories').createIndex({ ownerID: 1, alias: 1 }, { unique: true, sparse: true });
        const commands = new Set();
        client.on('commandStarted', e => commands.add(e.commandName));
        const basic = await audit(db);
        expect(commands.has('aggregate')).toBe(false);
        expect(basic.find(row => row.collection === 'botlocales').expected[0]).not.toHaveProperty('conflicts');
        const report = await audit(db, { duplicates: true });
        const expected = name => report.find(row => row.collection === name).expected;
        expect(expected('botlocales')[0]).toMatchObject({
            status: 'reviewOptions',
            conflicts: { duplicateGroups: 2, excessDocuments: 3, incompleteDocuments: 2, arrayDocuments: 0 }
        });
        expect(expected('forwardedmessages').map(index => index.status)).toEqual(['present', 'missing']);
        expect(expected('stories')[0].status).toBe('reviewOptions');
        expect(expected('firsttimemessages')[0].status).toBe('missingCollection');
        expect(JSON.stringify(report)).not.toContain('private-fixture');
        expect([...commands].sort()).toEqual(['aggregate', 'listCollections', 'listIndexes']);
    } finally {
        await client.close();
        await mongod.stop();
    }
}, 60_000);
