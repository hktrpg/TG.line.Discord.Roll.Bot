"use strict";

jest.mock('../modules/analytics', () => ({
	parseInput: jest.fn(async () => ({ text: '1', type: 'text' })),
	findRollModuleName: jest.fn(() => '0-advroll'),
}));

jest.mock('../modules/roll-worker/character-action', () => ({
	runCharacterAction: jest.fn(),
}));

const request = require('node:http');
const {
	createRollWorkerApp,
	isLoopbackRemoteAddress,
} = require('../modules/roll-worker/server');

function listen(app) {
	return new Promise((resolve) => {
		const server = app.listen(0, '127.0.0.1', () => {
			server.once('close', () => clearInterval(app.locals.peerIdleTimer));
			const { port } = server.address();
			resolve({ server, port });
		});
	});
}

function httpJson(port, method, path, body, extraHeaders = {}) {
	return new Promise((resolve, reject) => {
		const data = body ? JSON.stringify(body) : null;
		const req = request.request({
			hostname: '127.0.0.1',
			port,
			path,
			method,
			headers: {
				'Content-Type': 'application/json',
				...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
				...extraHeaders,
			},
		}, (res) => {
			let raw = '';
			res.on('data', (chunk) => { raw += chunk; });
			res.on('end', () => {
				let json = null;
				try { json = raw ? JSON.parse(raw) : null; } catch { json = raw; }
				resolve({ status: res.statusCode, body: json });
			});
		});
		req.on('error', reject);
		if (data) req.write(data);
		req.end();
	});
}

describe('isLoopbackRemoteAddress', () => {
	it('accepts IPv4 / IPv6 / mapped loopback', () => {
		expect(isLoopbackRemoteAddress('127.0.0.1')).toBe(true);
		expect(isLoopbackRemoteAddress('::1')).toBe(true);
		expect(isLoopbackRemoteAddress('localhost')).toBe(true);
		expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true);
		expect(isLoopbackRemoteAddress('10.0.0.1')).toBe(false);
		expect(isLoopbackRemoteAddress('')).toBe(false);
	});
});

describe('roll-worker HTTP server', () => {
	let server;
	let port;

	beforeAll(async () => {
		process.env.ROLL_WORKER_MODE = 'true';
		delete process.env.ROLL_WORKER_TOKEN;
		require('../modules/runtime/build-info').resetCache();
		const app = createRollWorkerApp({ allowNoToken: true });
		({ server, port } = await listen(app));
	});

	afterAll(async () => {
		await new Promise((resolve) => server.close(resolve));
		delete process.env.ROLL_WORKER_MODE;
	});

	it('reports receipt exhaustion before running a second mutation and retains the first reply', async () => {
		const app = await listen(createRollWorkerApp({ allowNoToken: true, receiptCapacity: 1, disableRateLimit: true }));
		try {
			const first = { inputStr: '1d6', botname: 'Telegram', workerRequestId: require('node:crypto').randomUUID() };
			const second = { ...first, workerRequestId: require('node:crypto').randomUUID() };
			const parse = params => httpJson(app.port, 'POST', '/v1/parse', params);
			const original = await parse(first);
			expect(original.status).toBe(200);
			expect(await parse(second)).toMatchObject({ status: 503, body: { code: 'WORKER_RECEIPTS_FULL' } });
			expect(await parse(first)).toEqual(original);
			const health = await httpJson(app.port, 'GET', '/health');
			expect(health.body.receipts).toEqual({ capacity: 1, used: 1, rejected: 1 });
		} finally {
			await new Promise(resolve => app.server.close(resolve));
		}
	});

	it('GET /health returns ok with counters', async () => {
		const res = await httpJson(port, 'GET', '/health');
		expect(res.status).toBe(200);
		expect(res.body.ok).toBe(true);
		expect(res.body.role).toBe('roll-worker');
		expect(typeof res.body.parseCount).toBe('number');
		expect(res.body.version).toBeDefined();
		expect(typeof res.body.version.display).toBe('string');
		expect(res.body.version.role).toBe('roll-worker');
	});

	it('health marks gateway peer up; CONNECTED always (standalone Worker)', async () => {
		const prevDebug = process.env.ROLL_WORKER_DEBUG;
		const prevChild = process.env.ROLL_WORKER_GATEWAY_CHILD;
		delete process.env.ROLL_WORKER_DEBUG;
		delete process.env.ROLL_WORKER_GATEWAY_CHILD;
		const lines = [];
		const spy = jest.spyOn(console, 'info').mockImplementation((m) => lines.push(String(m)));
		const res = await httpJson(port, 'GET', '/health', null, {
			'X-Roll-Gateway': 'Discord+Telegram',
		});
		spy.mockRestore();
		expect(res.status).toBe(200);
		expect(res.body.gateway).toBe('Discord+Telegram');
		expect(res.body.peers['Discord+Telegram']).toBe('up');
		expect(lines.some((l) => /CONNECTED/.test(l) && /gateway=Discord\+Telegram/.test(l))).toBe(true);

		// Same gateway: no second CONNECTED edge
		const lines2 = [];
		const spy2 = jest.spyOn(console, 'info').mockImplementation((m) => lines2.push(String(m)));
		await httpJson(port, 'GET', '/health', null, { 'X-Roll-Gateway': 'Discord+Telegram' });
		spy2.mockRestore();
		expect(lines2.some((l) => /CONNECTED/.test(l))).toBe(false);

		// Different gateway process label logs separately
		const lines3 = [];
		const spy3 = jest.spyOn(console, 'info').mockImplementation((m) => lines3.push(String(m)));
		await httpJson(port, 'GET', '/health', null, { 'X-Roll-Gateway': 'Whatsapp' });
		spy3.mockRestore();
		expect(lines3.some((l) => /CONNECTED/.test(l) && /gateway=Whatsapp/.test(l))).toBe(true);

		if (prevDebug === undefined) delete process.env.ROLL_WORKER_DEBUG;
		else process.env.ROLL_WORKER_DEBUG = prevDebug;
		if (prevChild === undefined) delete process.env.ROLL_WORKER_GATEWAY_CHILD;
		else process.env.ROLL_WORKER_GATEWAY_CHILD = prevChild;
	});

	it('GATEWAY_CHILD suppresses Worker CONNECTED (parent owns link line)', async () => {
		const prev = process.env.ROLL_WORKER_GATEWAY_CHILD;
		process.env.ROLL_WORKER_GATEWAY_CHILD = 'true';
		const lines = [];
		const spy = jest.spyOn(console, 'info').mockImplementation((m) => lines.push(String(m)));
		const res = await httpJson(port, 'GET', '/health', null, {
			'X-Roll-Gateway': 'QuietGateway',
		});
		spy.mockRestore();
		expect(res.status).toBe(200);
		expect(res.body.peers.QuietGateway).toBe('up');
		expect(lines.some((l) => /CONNECTED/.test(l))).toBe(false);
		if (prev === undefined) delete process.env.ROLL_WORKER_GATEWAY_CHILD;
		else process.env.ROLL_WORKER_GATEWAY_CHILD = prev;
	});

	it('executes concurrent and repeated copies of a mutation once', async () => {
		const analytics = require('../modules/analytics');
		const body = { inputStr: 'test mutation', botname: 'Telegram', workerRequestId: require('node:crypto').randomUUID() };
		const pending = Promise.withResolvers();
		const entered = Promise.withResolvers();
		analytics.parseInput.mockImplementationOnce(() => { entered.resolve(); return pending.promise; });
		const before = analytics.parseInput.mock.calls.length;
		const calls = [httpJson(port, 'POST', '/v1/parse', body), httpJson(port, 'POST', '/v1/parse', body)];
		try {
			await entered.promise;
		} finally {
			pending.resolve({ text: 'first result' });
		}
		const responses = await Promise.all(calls);
		responses.push(await httpJson(port, 'POST', '/v1/parse', body));
		expect(responses.map(r => r.body.text)).toEqual(Array(3).fill('first result'));
		expect(analytics.parseInput.mock.calls.length - before).toBe(1);
	});

	it('executes a retried character action once and rejects an invalid ID before execution', async () => {
		const { runCharacterAction } = require('../modules/roll-worker/character-action');
		const body = { doc: {}, item: 'attack', botname: 'WWW', workerRequestId: require('node:crypto').randomUUID() };
		runCharacterAction.mockResolvedValueOnce({ rplyVal: { text: 'first roll' } });
		const send = payload => httpJson(port, 'POST', '/v1/character-action', payload);
		const before = runCharacterAction.mock.calls.length;
		const first = await send(body);
		const again = await send(body);
		const invalid = await send({ ...body, workerRequestId: 'invalid' });
		expect(first.body.rplyVal.text).toBe('first roll');
		expect(again.body.rplyVal.text).toBe('first roll');
		expect(invalid.status).toBe(400);
		expect(runCharacterAction.mock.calls.length - before).toBe(1);
	});

	it('POST /v1/parse returns analytics result with proof marker', async () => {
		const res = await httpJson(port, 'POST', '/v1/parse', {
			inputStr: '1d3',
			botname: 'Telegram',
			locale: 'zh-tw',
		});
		expect(res.status).toBe(200);
		expect(res.body.text).toBe('1');
		expect(res.body._rollWorker).toBe(true);
	});

	it('POST /v1/parse returns needsLocal when analytics asks for it (nested)', async () => {
		const analytics = require('../modules/analytics');
		analytics.findRollModuleName.mockReturnValueOnce('z_admin');
		analytics.parseInput.mockResolvedValueOnce({
			needsLocal: true,
			moduleName: 'z_admin',
			LevelUp: 'LV UP!',
			statue: '★',
		});
		const res = await httpJson(port, 'POST', '/v1/parse', {
			inputStr: '.admin clusterhealth',
			botname: 'Discord',
			locale: 'zh-tw',
		});
		expect(res.status).toBe(503);
		expect(res.body.needsLocal).toBe(true);
		expect(res.body.LevelUp).toBe('LV UP!');
		expect(res.body.statue).toBe('★');
		expect(res.body.moduleName).toBe('z_admin');
	});

	it('POST /v1/parse allows Discord token module through to analytics (Phase 3)', async () => {
		const analytics = require('../modules/analytics');
		analytics.findRollModuleName.mockReturnValueOnce('token');
		analytics.parseInput.mockResolvedValueOnce({ text: 'token-help', type: 'text' });
		const res = await httpJson(port, 'POST', '/v1/parse', {
			inputStr: '.token help',
			botname: 'Discord',
			locale: 'zh-tw',
		});
		expect(res.status).toBe(200);
		expect(res.body._rollWorker).toBe(true);
		expect(res.body._rollWorkerModule).toBe('token');
		expect(res.body.text).toBe('token-help');
	});

	it('POST /v1/parse allows Discord openai module through to analytics (Phase 3b)', async () => {
		const analytics = require('../modules/analytics');
		analytics.findRollModuleName.mockReturnValueOnce('openai');
		analytics.parseInput.mockResolvedValueOnce({ text: 'ai-help', type: 'text' });
		const res = await httpJson(port, 'POST', '/v1/parse', {
			inputStr: '.ai help',
			botname: 'Discord',
			locale: 'zh-tw',
		});
		expect(res.status).toBe(200);
		expect(res.body._rollWorker).toBe(true);
		expect(res.body._rollWorkerModule).toBe('openai');
	});

	it('POST /v1/admin/shutdown accepts loopback when auth-off', async () => {
		const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
		const res = await httpJson(port, 'POST', '/v1/admin/shutdown', { drainMs: 5 });
		expect(res.status).toBe(200);
		expect(res.body.ok).toBe(true);
		expect(res.body.shuttingDown).toBe(true);
		const again = await httpJson(port, 'POST', '/v1/admin/shutdown', { drainMs: 5 });
		expect(again.status).toBe(200);
		expect(again.body.already).toBe(true);
		await new Promise((r) => setTimeout(r, 40));
		expect(exitSpy).toHaveBeenCalledWith(0);
		exitSpy.mockRestore();
	});
});

describe('roll-worker admin reload', () => {
	let server;
	let port;
	const reloadCalls = [];

	beforeAll(async () => {
		process.env.ROLL_WORKER_MODE = 'true';
		delete process.env.ROLL_WORKER_TOKEN;
		require('../modules/runtime/build-info').resetCache();
		const { createRollWorkerApp } = require('../modules/roll-worker/server');
		const app = createRollWorkerApp({
			allowNoToken: true,
			performAdminReload: (ctx) => {
				reloadCalls.push(ctx);
			},
		});
		({ server, port } = await new Promise((resolve) => {
			const s = app.listen(0, '127.0.0.1', () => {
				app.locals.httpServer = s;
				resolve({ server: s, port: s.address().port });
			});
		}));
	});

	afterAll(async () => {
		await new Promise((resolve) => server.close(resolve));
		delete process.env.ROLL_WORKER_MODE;
	});

	it('POST /v1/admin/reload accepts loopback and schedules self-restart', async () => {
		reloadCalls.length = 0;
		const res = await httpJson(port, 'POST', '/v1/admin/reload', { drainMs: 5 });
		expect(res.status).toBe(200);
		expect(res.body.ok).toBe(true);
		expect(res.body.reloading).toBe(true);
		expect(res.body.mode).toBe('self-restart');
		await new Promise((r) => setTimeout(r, 30));
		expect(reloadCalls.length).toBeGreaterThanOrEqual(1);
		expect(reloadCalls[0].drainMs).toBe(5);
	});
});


describe('worker drain', () => {
	it.each(['shutdown', 'reload'])('%s rejects new work and waits for the accepted mutation', async mode => {
		const analytics = require('../modules/analytics');
		const done = jest.fn();
		const app = createRollWorkerApp({ allowNoToken: true, performAdminReload: done, performShutdown: done });
		const { port, server } = await listen(app);
		const started = Promise.withResolvers();
		const result = Promise.withResolvers();
		analytics.parseInput.mockClear().mockImplementationOnce(() => {
			started.resolve();
			return result.promise;
		});
		const mutation = { botname: 'Telegram', inputStr: '.ch atk', workerRequestId: require('node:crypto').randomUUID() };
		const pending = httpJson(port, 'POST', '/v1/parse', mutation);
		try {
			await started.promise;
			await httpJson(port, 'POST', '/v1/admin/' + mode, { drainMs: 1000 });
			const health = await httpJson(port, 'GET', '/health');
			expect(health.body).toMatchObject({ ok: false, draining: true, inFlight: 1 });
			for (const url of ['/v1/parse', '/v1/character-action']) {
				expect(await httpJson(port, 'POST', url, {})).toMatchObject({
					status: 503, body: { code: 'WORKER_DRAINING', started: false },
				});
			}
			expect(await httpJson(port, 'POST', '/v1/parse', mutation)).toMatchObject({ status: 409 });
			expect(done).not.toHaveBeenCalled();
			result.resolve({ text: 'saved' });
			expect(await pending).toMatchObject({ body: { text: 'saved' } });
			expect(analytics.parseInput).toHaveBeenCalledTimes(1);
			expect(done).toHaveBeenCalledTimes(1);
		} finally {
			result.resolve({});
			await new Promise(resolve => server.close(resolve));
		}
	});

	it('a lost client does not complete the operation and timeout never claims a safe retry', () => {
		jest.useFakeTimers();
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const drain = require('../modules/roll-worker/drain').createWorkerDrain();
			const res = new (require('node:events').EventEmitter)();
			const complete = drain.enter(res);
			const done = jest.fn();
			drain.stop(3000, done);
			res.emit('close');
			jest.advanceTimersByTime(2999);
			expect(done).not.toHaveBeenCalled();
			jest.advanceTimersByTime(1);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('outcome unknown'));
			complete();
			expect(done).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
			jest.useRealTimers();
		}
	});
});
