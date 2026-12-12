'use strict';

// Offline verification using the locally installed mongod. Never use the application's URI.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');

async function run() {
    process.env.JEST_WORKER_ID = 'locale-fixture';
    process.env.MONGODB_LOCALE_WATCH = 'true';
    process.env.MONGODB_AUTO_INDEX = 'false';
    delete process.env.mongoURL;
    let replica;
    const writer = process.argv[2] === 'writer' && process.send;
    if (!writer) {
        if (!process.env.MONGOMS_SYSTEM_BINARY) throw new Error('Set MONGOMS_SYSTEM_BINARY to a local mongod');
        const { MongoMemoryReplSet } = require('mongodb-memory-server');
        replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: '127.0.0.1' } });
    }
    let connector;
    try {
        const uri = writer ? process.argv[3] : replica.getUri('locale_fixture');
        if (!uri.startsWith('mongodb://127.0.0.1:')) throw new Error('Local fixture only');
        process.env.mongoURL = uri;
        connector = require('../modules/db/connector');
        await connector.connect();
        const i18n = require('../modules/i18n/i18n');
        const keys = [{ scope: 'group', scopeId: 'group' }, { scope: 'user', scopeId: 'user' }];
        if (writer) {
            for (const key of keys) {
                const result = await i18n.setLocale({ ...key, locale: 'en' });
                assert.ok(result.ok);
            }
            process.send('saved');
            return;
        }
        const read = async () => Promise.all([
            i18n.resolveLocale({ groupid: 'group' }), i18n.resolveLocale({ userid: 'user' }),
            ...keys.map(key => i18n.findStoredLocale(key))
        ]);
        assert.deepEqual(await read(), [i18n.DEFAULT_LOCALE, i18n.DEFAULT_LOCALE, null, null]);
        const child = fork(__filename, ['writer', uri], { windowsHide: true });
        const exited = once(child, 'exit');
        const saved = once(child, 'message');
        const result = await Promise.race([saved, exited]);
        assert.equal(result[0], 'saved');
        const start = Date.now();
        let locales = await read();
        while (locales.some(locale => locale !== 'en') && Date.now() - start < 5000) {
            await wait(25);
            locales = await read();
        }
        assert.deepEqual(locales, ['en', 'en', 'en', 'en']);
        console.log('Both scopes and both caches updated across processes in ' + (Date.now() - start) + ' ms after acknowledgement');
        assert.deepEqual(await exited, [0, null]);
    } finally {
        connector?.notifyShuttingDown();
        await connector?.disconnect({ permanent: true });
        await replica?.stop();
    }
}

run().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
