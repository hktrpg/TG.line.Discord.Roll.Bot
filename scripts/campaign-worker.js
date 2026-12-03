'use strict';

require('dotenv').config({ quiet: true });
const { setTimeout: wait } = require('node:timers/promises');
const mongoose = require('mongoose');
const { collections, ensureIndexes } = require('../modules/campaign/domain');
const { prune, mediaRoot } = require('../modules/campaign/media');
const { workOnce } = require('../modules/campaign/jobs');
async function main() {
    mediaRoot();
    await mongoose.connect(process.env.mongoURL);
    const db = mongoose.connection.db;
    await ensureIndexes(db);
    const c = collections(db);
    if (process.argv.length > 2) {
        try {
            const [action, id] = process.argv.slice(2);
            if (action !== '--confirm-unbilled' || !/^[\da-f-]{36}$/.test(id || '')) {
                throw new Error('Usage: campaign-worker.js --confirm-unbilled <media-id>');
            }
            const result = await c.media.updateOne(
                {
                    _id: id,
                    state: 'failed',
                    failedStep: 'working',
                    pending: { $type: 'number' },
                    expires: { $gt: new Date() }
                },
                { $set: { pending: null, error: '管理員已確認未計費，可重試' } }
            );
            if (!result.modifiedCount) throw new Error('找不到待核對的有效音軌');
            console.log('已確認此片段可重試。');
        } finally {
            await mongoose.disconnect();
        }
        return;
    }
    let stopping = false,
        lastCleanup = 0;
    for (const event of ['SIGTERM', 'SIGINT'])
        process.once(event, () => {
            stopping = true;
        });
    try {
        while (!stopping) {
            try {
                if (Date.now() - lastCleanup > 600_000) {
                    await prune(c);
                    lastCleanup = Date.now();
                }
                if (!(await workOnce(c))) await wait(1500);
            } catch (error) {
                console.error('[campaign worker]', error.message);
                await wait(5000);
            }
        }
    } finally {
        await mongoose.disconnect();
    }
}
main().catch((error) => {
    console.error('[campaign worker]', error.message);
    process.exitCode = 1;
});
