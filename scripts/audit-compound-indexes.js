'use strict';

// Read-only comparison against the reviewed #1049 plan. Do not load schema.js:
// application startup also maintains unrelated indexes.
const plan = require('./compound-indexes-1049.json');
const maxTimeMS = 10_000;

function summarizeIndex(index) {
    return {
        key: index.key,
        unique: Boolean(index.unique),
        sparse: Boolean(index.sparse),
        partial: Boolean(index.partialFilterExpression),
        collation: Boolean(index.collation),
        hidden: Boolean(index.hidden)
    };
}

function compare(spec, actual) {
    const sameKey = actual.filter(index => JSON.stringify(index.key) === JSON.stringify(spec.key));
    if (sameKey.length === 0) return 'missing';
    return sameKey.some(index => index.unique === Boolean(spec.unique)
        && !index.sparse && !index.partial && !index.collation && !index.hidden)
        ? 'present' : 'reviewOptions';
}

async function countConflicts(collection, key) {
    // The five proposed unique indexes are scalar and non-sparse. Missing keys
    // and explicit nulls share an index value. Never return actual field values.
    const fields = Object.keys(key).map(name => '$' + name);
    const values = fields.map(field => ({ $ifNull: [field, null] }));
    const [summary] = await collection.aggregate([
        { $group: {
            _id: values,
            docs: { $sum: 1 },
            incomplete: { $sum: { $cond: [{ $in: [null, values] }, 1, 0] } },
            arrays: { $sum: { $cond: [{ $or: fields.map(field => ({ $isArray: field })) }, 1, 0] } }
        } },
        { $group: {
            _id: null,
            duplicateGroups: { $sum: { $cond: [{ $gt: ['$docs', 1] }, 1, 0] } },
            excessDocuments: { $sum: { $subtract: ['$docs', 1] } },
            incompleteDocuments: { $sum: '$incomplete' },
            arrayDocuments: { $sum: '$arrays' }
        } },
        { $project: { _id: 0 } }
    ], { maxTimeMS, allowDiskUse: false }).toArray();
    return summary || { duplicateGroups: 0, excessDocuments: 0, incompleteDocuments: 0, arrayDocuments: 0 };
}

async function audit(db, { duplicates = false } = {}) {
    const report = [];
    for (const [name, specs] of Object.entries(plan)) {
        const collection = db.collection(name);
        const collections = await db.listCollections({ name }, { nameOnly: true, maxTimeMS }).toArray();
        const exists = collections.length > 0;
        const indexes = exists ? await collection.listIndexes({ maxTimeMS }).toArray() : [];
        const actual = indexes.map(summarizeIndex);
        const expected = [];
        for (const spec of specs) {
            const status = exists ? compare(spec, actual) : 'missingCollection';
            const row = { ...spec, status };
            if (spec.unique && duplicates && exists) row.conflicts = await countConflicts(collection, spec.key);
            expected.push(row);
        }
        report.push({ collection: name, actual, expected });
    }
    return report;
}

async function main(args) {
    if (args.length === 0) {
        console.log(JSON.stringify(plan, null, 2));
        return;
    }
    if (args[0] !== '--read' || args.length > 2 || (args.length === 2 && args[1] !== '--duplicates')) {
        throw new Error('Usage: node scripts/audit-compound-indexes.js [--read [--duplicates]]');
    }
    const uri = process.env.HKTRPG_INDEX_AUDIT_URI || '';
    if (!/^mongodb(?:\+srv)?:\/\/[^/]+\/[^/?#]+/i.test(uri)) {
        throw new Error('Set HKTRPG_INDEX_AUDIT_URI with an explicit database name and read-only role.');
    }
    let client;
    try {
        const { MongoClient } = require('mongoose').mongo;
        client = new MongoClient(uri, { maxPoolSize: 1, serverSelectionTimeoutMS: maxTimeMS });
        await client.connect();
        const result = await audit(client.db(), { duplicates: args.includes('--duplicates') });
        console.log(JSON.stringify(result, null, 2));
    } catch {
        throw new Error('Index audit incomplete. Check read permissions, connection and operation time limits.');
    } finally {
        await client?.close().catch(() => {});
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { audit };
