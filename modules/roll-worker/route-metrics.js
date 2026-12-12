'use strict';

const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');

// Only the last 512 attempts per process. Group on read, never allocate a map per user.
const LIMIT = 512;
const ring = [];
let cursor = 0;
let lastReport = 0;
const enabled = () => process.env.ROLL_WORKER_METRICS === 'true';

function traceId(value) {
    return typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value : randomUUID();
}

function recent() {
    return [...ring.slice(cursor), ...ring.slice(0, cursor)].map(row => ({ ...row }));
}

function p95(values) {
    if (values.length === 0) return null;
    values.sort((a, b) => a - b);
    return Math.ceil(values[Math.ceil(values.length * 0.95) - 1]);
}

function summary() {
    const groups = new Map();
    for (const row of ring) {
        const key = row.command + ':' + row.mode;
        if (!groups.has(key)) groups.set(key, { command: row.command, mode: row.mode, elapsed: [], waits: [], reasons: {} });
        const group = groups.get(key);
        group.elapsed.push(row.elapsedMs);
        if (row.queueMs !== null) group.waits.push(row.queueMs);
        if (row.reason) group.reasons[row.reason] = (group.reasons[row.reason] || 0) + 1;
    }
    return [...groups.values()].map(group => ({
        command: group.command, mode: group.mode, attempts: group.elapsed.length,
        p95Ms: p95(group.elapsed), replays: group.waits.length, queueP95Ms: p95(group.waits), reasons: group.reasons
    }));
}

function record(meta, elapsedMs) {
    // Never copy the request, response or exception. Command keys come from the roll registry.
    if (!meta.command) return;
    ring[cursor] = {
        requestId: traceId(meta.requestId),
        command: meta.command,
        mode: meta.mode,
        reason: meta.reason || null,
        elapsedMs,
        queueMs: Number.isFinite(meta.queueMs) ? Math.max(0, meta.queueMs) : null
    };
    cursor = (cursor + 1) % LIMIT;
    const now = Date.now();
    if (now - lastReport >= 60_000) {
        lastReport = now;
        console.info('[RollWorker] route metrics', JSON.stringify(summary()));
    }
}

async function measure(meta, run) {
    if (!enabled()) return run();
    const start = performance.now();
    try {
        const result = await run();
        if (result?.deferred) meta.mode = 'deferred';
        return result;
    } catch (error) {
        meta.reason ||= 'error';
        throw error;
    } finally {
        // Telemetry failure must never cause the gateway to replay a completed command.
        try { record(meta, performance.now() - start); } catch { /* best effort */ }
    }
}

module.exports = { enabled, measure, traceId, recent, summary };
