'use strict';

const { performance } = require('node:perf_hooks');
const metrics = require('../modules/roll-worker/route-metrics');

const original = process.env.ROLL_WORKER_METRICS;
beforeEach(() => {
    jest.spyOn(console, 'info').mockImplementation(() => {});
    process.env.ROLL_WORKER_METRICS = 'true';
});
afterEach(() => {
    jest.restoreAllMocks();
    if (original === undefined) delete process.env.ROLL_WORKER_METRICS;
    else process.env.ROLL_WORKER_METRICS = original;
});

test('opt-in, bounded window, nearest-rank p95 and replay-only queue times', async () => {
    const meta = { command: '2-coc', mode: 'primary', requestId: 'private', inputStr: 'private' };
    delete process.env.ROLL_WORKER_METRICS;
    await metrics.measure(meta, async () => 'ok');
    expect(metrics.recent()).toEqual([]);
    process.env.ROLL_WORKER_METRICS = 'true';
    for (let i = 0; i < 512; i++) await metrics.measure({ command: 'other', mode: 'embedded' }, async () => 'ok');
    const timer = jest.spyOn(performance, 'now');
    for (let i = 1; i <= 20; i++) {
        timer.mockReturnValueOnce(0).mockReturnValueOnce(i);
        await metrics.measure({ ...meta, queueMs: i === 1 ? 100 : undefined }, async () => 'private');
    }
    const rows = metrics.recent();
    expect(rows).toHaveLength(512);
    expect(JSON.stringify(rows)).not.toContain('private');
    expect(metrics.summary()).toContainEqual({
        command: '2-coc', mode: 'primary', attempts: 20, p95Ms: 19, replays: 1, queueP95Ms: 100, reasons: {}
    });
});

test('preserves thrown errors and never retains their messages', async () => {
    const err = new Error('private details');
    await expect(metrics.measure({ command: 'rollbase', mode: 'worker' }, async () => { throw err; })).rejects.toBe(err);
    expect(metrics.recent().at(-1)).toMatchObject({ reason: 'error', mode: 'worker' });
    expect(JSON.stringify(metrics.recent())).not.toContain('private details');
});
