'use strict';

// Keep in-flight and recently completed mutations on this Worker. The gateway
// does not retry ambiguous writes across Worker restarts or failover.
class ReceiptCapacityError extends Error {
    constructor() {
        super('Worker request history is full');
        this.status = 503;
    }
}

function createParseReceipts(capacity = 4096) {
    const entries = new Map();
    const ttl = 15 * 60_000;
    let nextSweep = 0;
    let rejected = 0;
    async function execute(key, parse) {
        if (!key) return parse();
        const now = Date.now();
        if (now >= nextSweep) {
            for (const [id, entry] of entries) {
                if (entry.expires <= now) entries.delete(id);
            }
            nextSweep = now + 30_000;
        }
        const previous = entries.get(key);
        if (previous) {
            if (previous.pending) return previous.pending;
            if (previous.json !== undefined) return JSON.parse(previous.json);
            throw Object.assign(new Error('Request already processed; outcome unavailable'), { status: 409 });
        }
        if (entries.size >= capacity) {
            rejected++;
            throw new ReceiptCapacityError();
        }
        const entry = { expires: Infinity, pending: Promise.resolve().then(parse) };
        entries.set(key, entry);
        try {
            const result = await entry.pending;
            const json = JSON.stringify(result ?? null);
            // Retain a receipt even if the result is too large to keep for redelivery.
            if (Buffer.byteLength(json) <= 8192) entry.json = json;
            return result;
        } finally {
            delete entry.pending;
            entry.expires = Date.now() + ttl;
        }
    }
    return { execute, has: key => entries.has(key), stats: () => ({ capacity, used: entries.size, rejected }) };
}

function receiptKey(route, params) {
    const id = params.workerRequestId;
    if (id === undefined) return null;
    if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
        throw Object.assign(new Error('Invalid worker request ID'), { status: 400 });
    }
    return JSON.stringify([route, params.botname, params.groupid, params.userid, id]);
}

module.exports = { createParseReceipts, receiptKey, ReceiptCapacityError };
