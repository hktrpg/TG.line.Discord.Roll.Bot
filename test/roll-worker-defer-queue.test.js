"use strict";

const deferQueue = require('../modules/roll-worker/defer-queue');

describe('roll-worker defer-queue', () => {
	const prev = {};

	beforeEach(() => {
		for (const key of [
			'ROLL_WORKER_REMOTE_ONLY',
			'ROLL_WORKER_URL',
			'ROLL_WORKER_DEFER_BUSY',
			'ROLL_WORKER_DEFER_MAX',
			'ROLL_WORKER_DEFER_PER_USER',
			'ROLL_WORKER_DEFER_TTL_MS',
		]) {
			prev[key] = process.env[key];
		}
		process.env.ROLL_WORKER_REMOTE_ONLY = 'true';
		process.env.ROLL_WORKER_URL = 'http://127.0.0.1:20612';
		delete process.env.ROLL_WORKER_DEFER_BUSY;
		process.env.ROLL_WORKER_DEFER_MAX = '5';
		process.env.ROLL_WORKER_DEFER_PER_USER = '2';
		process.env.ROLL_WORKER_DEFER_TTL_MS = '60000';
		deferQueue.resetDeferQueue();
		deferQueue.setReplayFn(null);
	});

	afterEach(() => {
		deferQueue.resetDeferQueue();
		deferQueue.setReplayFn(null);
		for (const [key, value] of Object.entries(prev)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it('isDeferBusyActive only when remote-only + URL', () => {
		expect(deferQueue.isDeferBusyActive()).toBe(true);
		delete process.env.ROLL_WORKER_REMOTE_ONLY;
		expect(deferQueue.isDeferBusyActive()).toBe(false);
		process.env.ROLL_WORKER_REMOTE_ONLY = 'true';
		process.env.ROLL_WORKER_DEFER_BUSY = 'false';
		expect(deferQueue.isDeferBusyActive()).toBe(false);
	});

	it('does not enqueue without replyTarget', () => {
		const r = deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d100', userid: 'u1', botname: 'Telegram' },
		});
		expect(r.ok).toBe(false);
		expect(deferQueue.size()).toBe(0);
	});

	it('preserves LINE private mode and the original GM IDs on replay', async () => {
		const target = { botname: 'Line', targetId: 'room', userid: 'roller', privatemsg: 3, lineGmIds: ['gm-a'] };
		expect(deferQueue.enqueue({ reason: 'transport', params: { userid: 'roller' }, replyTarget: target }).ok).toBe(true);
		target.lineGmIds.push('gm-b');
		const deliver = jest.fn();
		deferQueue.registerDeliverer('Line', deliver);
		deferQueue.setReplayFn(async () => ({ text: 'roll' }));
		await deferQueue.tryDrain();
		expect(deliver.mock.calls[0][0].replyTarget).toMatchObject({ privatemsg: 3, lineGmIds: ['gm-a'] });
	});

	it('enqueues and respects per-user cap', () => {
		const target = { botname: 'Telegram', chatId: 'c1', userid: 'u1' };
		expect(deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d3', userid: 'u1', botname: 'Telegram' },
			replyTarget: target,
		}).ok).toBe(true);
		expect(deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d4', userid: 'u1', botname: 'Telegram' },
			replyTarget: target,
		}).ok).toBe(true);
		expect(deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d5', userid: 'u1', botname: 'Telegram' },
			replyTarget: target,
		}).ok).toBe(false);
		expect(deferQueue.size()).toBe(2);
	});

	it('does not defer mutator-style reasons', () => {
		expect(deferQueue.isDeferrableReason('workerErrorNoFallback')).toBe(false);
		expect(deferQueue.enqueue({
			reason: 'workerErrorNoFallback',
			params: { inputStr: '.discord html', userid: 'u1' },
			replyTarget: { botname: 'Discord', channelId: 'c', userid: 'u1' },
		}).ok).toBe(false);
	});

	it('defers primaryStopped for REMOTE_ONLY replay after restart', () => {
		expect(deferQueue.isDeferrableReason('primaryStopped')).toBe(true);
		expect(deferQueue.enqueue({
			reason: 'primaryStopped',
			params: { inputStr: '1d6', userid: 'u1', botname: 'Telegram' },
			replyTarget: { botname: 'Telegram', chatId: 'c1', userid: 'u1' },
		}).ok).toBe(true);
		expect(deferQueue.size()).toBe(1);
	});

	it('drains with replay + deliverer', async () => {
		const delivered = [];
		deferQueue.registerDeliverer('Telegram', async (job, result) => {
			delivered.push({ id: job.id, text: result.text });
		});
		deferQueue.setReplayFn(async () => ({ text: 'ok-later', type: 'text' }));
		deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d100', userid: 'u2', botname: 'Telegram' },
			replyTarget: { botname: 'Telegram', chatId: 'c2', userid: 'u2' },
		});
		const r = await deferQueue.tryDrain({ batch: 10 });
		expect(r.drained).toBe(1);
		expect(delivered).toEqual([{ id: expect.any(Number), text: 'ok-later' }]);
		expect(deferQueue.size()).toBe(0);
	});

	it('retries delivery with the original roll and counts busy attempts fairly', async () => {
		const replay = jest.fn()
			.mockResolvedValueOnce({ text: 'original' })
			.mockResolvedValueOnce({ busy: true })
			.mockResolvedValue({ text: 'next' });
		const deliver = jest.fn().mockRejectedValueOnce(new Error('send failed')).mockResolvedValue();
		deferQueue.setReplayFn(replay);
		deferQueue.registerDeliverer('Test', deliver);
		for (const userid of ['a', 'b', 'c', 'd']) {
			deferQueue.enqueue({ reason: 'transport', params: { userid }, replyTarget: { botname: 'Test' } });
		}
		expect(await deferQueue.tryDrain({ batch: 2 })).toMatchObject({ drained: 0, size: 4 });
		expect(replay).toHaveBeenCalledTimes(2);
		await deferQueue.tryDrain({ batch: 2 });
		expect(replay.mock.calls.map(([job]) => job.userid)).toEqual(['a', 'b', 'c', 'd']);
		await deferQueue.tryDrain({ batch: 2 });
		expect(replay.mock.calls.map(([job]) => job.userid)).toEqual(['a', 'b', 'c', 'd', 'b']);
		expect(deliver.mock.calls.filter(([job]) => job.userid === 'a').map(([, r]) => r.text)).toEqual(['original', 'original']);
		expect(deferQueue.size()).toBe(0);
	});

	it.each(['ECONNRESET', 'socket hang up', 'Network Error'])('does not treat %s as proof that a mutation never started', message => {
		expect(deferQueue.isPreFlightConnectError(new Error(message))).toBe(false);
	});

	it('isTransportSafeError detects connection failures', () => {
		expect(deferQueue.isTransportSafeError(new Error('connect ECONNREFUSED 127.0.0.1:20612'))).toBe(true);
		expect(deferQueue.isTransportSafeError(new Error('timeout of 120000ms exceeded'))).toBe(true);
		expect(deferQueue.isTransportSafeError(new Error('Unauthorized'))).toBe(false);
	});

	it('isPreFlightConnectError excludes timeouts', () => {
		expect(deferQueue.isPreFlightConnectError(new Error('connect ECONNREFUSED 127.0.0.1:20612'))).toBe(true);
		expect(deferQueue.isPreFlightConnectError(new Error('getaddrinfo ENOTFOUND host'))).toBe(true);
		expect(deferQueue.isPreFlightConnectError(new Error('timeout of 120000ms exceeded'))).toBe(false);
		expect(deferQueue.isPreFlightConnectError(new Error('ETIMEDOUT'))).toBe(false);
		expect(deferQueue.isPreFlightConnectError(Object.assign(new Error('ECONNREFUSED'), { status: 500 }))).toBe(false);
		expect(deferQueue.isPreFlightConnectError(new Error('Unauthorized'))).toBe(false);
	});

	it('purgeExpired notifies deliverer for expired jobs', async () => {
		const delivered = [];
		deferQueue.registerDeliverer('Telegram', async (job, result) => {
			delivered.push({ id: job.id, text: result.text, dropped: result._deferDropped });
		});
		process.env.ROLL_WORKER_DEFER_TTL_MS = '1';
		const enq = deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d6', userid: 'u-exp', botname: 'Telegram', locale: 'en' },
			replyTarget: { botname: 'Telegram', chatId: 'c-exp', userid: 'u-exp' },
		});
		expect(enq.ok).toBe(true);
		await new Promise((r) => setTimeout(r, 5));
		const n = await deferQueue.purgeExpired();
		expect(n).toBe(1);
		expect(deferQueue.size()).toBe(0);
		await new Promise((r) => setTimeout(r, 50));
		expect(delivered).toHaveLength(1);
		expect(delivered[0].dropped).toBe('expire');
		expect(delivered[0].text).toBeTruthy();
	});

	it('queue-full drop notifies deliverer for oldest job', async () => {
		const delivered = [];
		deferQueue.registerDeliverer('Telegram', async (job, result) => {
			delivered.push({ id: job.id, dropped: result._deferDropped, text: result.text });
		});
		process.env.ROLL_WORKER_DEFER_MAX = '2';
		process.env.ROLL_WORKER_DEFER_PER_USER = '10';
		const target = (uid) => ({ botname: 'Telegram', chatId: `c-${uid}`, userid: uid });
		expect(deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d1', userid: 'a', botname: 'Telegram' },
			replyTarget: target('a'),
		}).ok).toBe(true);
		expect(deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d2', userid: 'b', botname: 'Telegram' },
			replyTarget: target('b'),
		}).ok).toBe(true);
		expect(deferQueue.enqueue({
			reason: 'transport',
			params: { inputStr: '1d3', userid: 'c', botname: 'Telegram' },
			replyTarget: target('c'),
		}).ok).toBe(true);
		expect(deferQueue.size()).toBe(2);
		await new Promise((r) => setTimeout(r, 50));
		expect(delivered.some((d) => d.dropped === 'full')).toBe(true);
		expect(delivered.find((d) => d.dropped === 'full').text).toBeTruthy();
	});

	it('retries delivery of the same completed roll without replaying it', async () => {
		const replyTarget = { botname: 'Telegram', chatId: 'c', userid: 'a' };
		deferQueue.enqueue({ reason: 'transport', params: { userid: 'a', inputStr: '1d6' }, replyTarget });
		const replay = jest.fn(async () => ({ text: 'rolled' }));
		const deliver = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(true);
		deferQueue.registerDeliverer('Telegram', deliver);
		deferQueue.setReplayFn(replay);
		expect(await deferQueue.tryDrain()).toMatchObject({ drained: 0, size: 1 });
		expect(await deferQueue.tryDrain()).toMatchObject({ drained: 1, size: 0 });
		expect(replay).toHaveBeenCalledTimes(1);
		expect(deliver.mock.calls[1][1]).toBe(deliver.mock.calls[0][1]);
	});

	it('expires unstarted jobs even when a previous replay crosses their deadline', async () => {
		const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
		try {
			const deliver = jest.fn();
			const replay = jest.fn(async () => {
				now.mockReturnValue(61_000);
				return { text: 'first' };
			});
			deferQueue.registerDeliverer('Telegram', deliver);
			deferQueue.setReplayFn(replay);
			for (const userid of ['a', 'b']) {
				const replyTarget = { botname: 'Telegram', chatId: 'c', userid };
				expect(deferQueue.enqueue({ reason: 'transport', params: { userid, inputStr: '1d6' }, replyTarget }).ok).toBe(true);
			}
			expect(await deferQueue.tryDrain({ batch: 2 })).toMatchObject({ drained: 1, size: 0 });
			expect(replay).toHaveBeenCalledTimes(1);
			expect(deliver.mock.calls[1][1]).toMatchObject({ _deferDropped: 'expire' });
		} finally {
			now.mockRestore();
		}
	});
});
