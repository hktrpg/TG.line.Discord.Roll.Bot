'use strict';

const os = require('node:os');
const { once } = require('node:events');
const Agenda = require('agenda');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { connectAgenda } = require('../modules/runtime/agenda-mongo');

test('Agenda 4 stores, locks and unlocks jobs with the current MongoDB driver', async () => {
    const server = await MongoMemoryServer.create();
    const agenda = new Agenda();
    const other = new Agenda();
    const uri = server.getUri('agenda_test');
    try {
        for (const queue of [agenda, other]) {
            await connectAgenda(queue, uri, { runtimeAdapters: { os }, serverSelectionTimeoutMS: 5000 });
            queue.define('fixture', async () => {});
        }
        const db = agenda._db.db().collection('agendaAtHKTRPG');
        const indexes = await db.indexes();
        expect(indexes.map(index => index.name)).toContain('findAndLockNextJobIndex');
        const job = await agenda.schedule(new Date(Date.now() + 60_000), 'fixture', { count: 1 });
        const id = job.attrs._id;
        expect(id).toBeDefined();
        job.attrs.data.count = 2;
        await job.save();
        const [saved] = await other.jobs({ _id: id });
        expect(saved.attrs.data.count).toBe(2);
        expect(await other.disable({ _id: id })).toBe(1);
        expect(await other.enable({ _id: id })).toBe(1);

        agenda._nextScanAt = other._nextScanAt = new Date(Date.now() + 120_000);
        const lock = queue => queue._findAndLockNextJob('fixture', queue._definitions.fixture);
        const first = await lock(agenda);
        expect(first.attrs._id.equals(id)).toBe(true);
        expect(await lock(other)).toBeUndefined();
        agenda._lockedJobs.push(first);
        await agenda.stop();
        const second = await lock(other);
        expect(second.attrs._id.equals(id)).toBe(true);
        await second.remove();
        expect(await db.countDocuments()).toBe(0);

        await agenda.every('1 hour', 'recurring', {}, { skipImmediate: true });
        await other.every('1 hour', 'recurring', {}, { skipImmediate: true });
        expect(await db.countDocuments({ name: 'recurring' })).toBe(1);
        expect(await agenda.cancel({ name: 'recurring' })).toBe(1);

        const handler = jest.fn(async () => {});
        agenda.define('due', handler);
        const done = once(agenda, 'complete:due', { signal: AbortSignal.timeout(5000) });
        await other.now('due', { sample: true });
        await agenda.start();
        const [completed] = await done;
        expect(handler).toHaveBeenCalledTimes(1);
        expect(completed.attrs.failedAt).toBeUndefined();
        const row = await db.findOne({ name: 'due' });
        expect(row.lastFinishedAt).toBeTruthy();
        expect(row.lockedAt).toBeNull();
    } finally {
        await Promise.all([agenda.stop(), other.stop()]);
        await Promise.all([agenda.close(), other.close()]);
        await server.stop();
    }
}, 45_000);
