'use strict';

const { findNextSerial } = require('./serial');

const indexes = new WeakMap();

// Keep the oldest owner of each existing number. Assign gaps only to records
// that were missing a number or shared one with another character.
async function readSerials(model, userID) {
    for (let attempt = 0; attempt < 12; attempt++) {
        const rows = await model.find({ userID }).sort({ _id: 1 }).lean();
        const used = new Set();
        const pending = [];
        for (const row of rows) {
            if (Number.isSafeInteger(row.serial) && row.serial >= 1 && !used.has(row.serial)) used.add(row.serial);
            else pending.push(row);
        }
        if (pending.length === 0) return rows;
        // Reserve legacy digit strings before assigning free numbers to unnamed slots.
        const preferred = new Map();
        for (const row of pending) {
            if (typeof row.serial !== 'string' || !/^\d+$/.test(row.serial)) continue;
            const n = Number(row.serial);
            if (Number.isSafeInteger(n) && n > 0 && !used.has(n)) {
                used.add(n);
                preferred.set(row, n);
            }
        }
        try {
            for (const row of pending) {
                const serial = preferred.get(row) ?? findNextSerial([...used]);
                const updated = await model.collection.updateOne({ _id: row._id, serial: { $eq: row.serial ?? null } }, { $set: { serial } });
                if (!updated.matchedCount) break;
                used.add(serial);
            }
        } catch (error) {
            if (error.code !== 11_000) throw error;
        }
    }
    throw new Error('Concurrent character serial changes did not settle');
}

async function prepareIndex(model) {
    const create = () => model.collection.createIndex({ userID: 1, serial: 1 }, {
        unique: true, partialFilterExpression: { userID: { $type: 'string' }, serial: { $type: 'number' } },
    });
    try {
        await create();
    } catch (error) {
        if (error.code !== 11_000) throw error;
        const duplicates = model.aggregate([
            { $match: { userID: { $type: 'string' }, serial: { $type: 'number' } } },
            { $group: { _id: { userID: '$userID', serial: '$serial' }, count: { $sum: 1 } } },
            { $match: { count: { $gt: 1 } } },
            { $group: { _id: '$_id.userID' } },
        ]).cursor();
        for await (const { _id } of duplicates) await readSerials(model, _id);
        await create();
    }
}

async function listNames(model, userID) {
    if (!indexes.has(model)) {
        indexes.set(model, prepareIndex(model).catch(error => { indexes.delete(model); throw error; }));
    }
    await indexes.get(model);
    return readSerials(model, userID);
}

async function saveName(model, userID, character, limit) {
    for (let attempt = 0; attempt <= limit; attempt++) {
        const rows = await listNames(model, userID);
        const existing = rows.find(row => row.name === character.name);
        if (!existing && rows.length >= limit) return null;
        const values = { imageLink: character.imageLink, shortName: character.shortName };
        try {
            if (existing) {
                const updated = await model.findOneAndUpdate({ _id: existing._id }, { $set: values }, { returnDocument: 'after', runValidators: true });
                if (updated) return updated;
            } else {
                return await model.findOneAndUpdate({ userID, name: character.name }, {
                    $set: values, $setOnInsert: { serial: findNextSerial(rows.map(row => row.serial)) },
                }, { upsert: true, runValidators: true, returnDocument: 'after' });
            }
        } catch (error) {
            if (error.code !== 11_000) throw error;
        }
    }
    throw new Error('Unable to reserve a character serial');
}

module.exports = { listNames, saveName };
