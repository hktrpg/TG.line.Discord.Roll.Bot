"use strict";

jest.mock('../modules/roll-worker/client', () => ({
	isEnabled: jest.fn(),
	isLocalEnabled: jest.fn(() => false),
	getConfig: jest.fn(() => ({
		url: 'http://127.0.0.1:20612',
		token: '',
		timeoutMs: 30_000,
	})),
	getLocalConfig: jest.fn(() => ({
		url: '',
		token: '',
		timeoutMs: 30_000,
	})),
	parse: jest.fn(),
	parseLocal: jest.fn(),
	beginLinkMonitor: jest.fn(),
}));

jest.mock('../modules/analytics', () => ({
	parseInput: jest.fn(async () => ({ text: 'local-ok', type: 'text' })),
	findRollModuleName: jest.fn(() => '2-coc'),
}));

jest.mock('../modules/i18n/i18n.js', () => {
	const DEFAULT_LOCALE = 'zh-tw';
	return {
		DEFAULT_LOCALE,
		init: jest.fn(async () => {}),
		clearLocaleCache: jest.fn(),
		createTranslator: jest.fn(() => (key) => {
			if (key === 'common.errors.system_busy') {
				return 'SYSTEM_BUSY_I18N';
			}
			return key;
		}),
	};
});

const client = require('../modules/roll-worker/client');
const analytics = require('../modules/analytics');
const parseRouter = require('../modules/roll-worker/parse-router');

describe('roll-worker parse-router', () => {
	const originalEnv = process.env.ROLL_WORKER_URL;

	beforeEach(() => {
		jest.clearAllMocks();
		delete process.env.ROLL_WORKER_URL;
		client.isEnabled.mockReturnValue(false);
		analytics.findRollModuleName.mockReturnValue('2-coc');
		analytics.parseInput.mockResolvedValue({ text: 'local-ok', type: 'text' });
	});

	afterAll(() => {
		if (originalEnv === undefined) {
			delete process.env.ROLL_WORKER_URL;
		} else {
			process.env.ROLL_WORKER_URL = originalEnv;
		}
	});


	it.each(['group', 'user'])('invalidates a remote %s locale immediately without exposing metadata', async scope => {
		client.isEnabled.mockReturnValue(true);
		analytics.findRollModuleName.mockReturnValue('lang');
		client.parse.mockResolvedValueOnce({ text: 'saved', localeChanged: { scope, scopeId: 'target', locale: 'en' } });
		const result = await parseRouter.parseInput({
			botname: 'Telegram', inputStr: '.lang en', userid: 'target',
			groupid: scope === 'group' ? 'target' : null,
		});
		expect(require('../modules/i18n/i18n').clearLocaleCache).toHaveBeenCalledWith(scope, 'target');
		expect(result).toEqual({ text: 'saved' });
	});

	it('never resubmits the parent when the local child fails', async () => {
		client.isEnabled.mockReturnValue(true);
		analytics.findRollModuleName.mockReturnValue('z_character');
		client.parse.mockResolvedValueOnce({
			needsLocal: true, nestedNeedsLocal: true, nestedInputStr: '.token', parentResult: { text: 'saved' },
		});
		analytics.parseInput.mockRejectedValueOnce(Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' }));
		const result = await parseRouter.parseInput({ inputStr: '.ch atk', botname: 'Telegram' });
		expect(result.text).toBe('saved');
		expect(analytics.parseInput).toHaveBeenCalledTimes(1);
		expect(client.parseLocal).not.toHaveBeenCalled();
	});

	it('uses local analytics when worker URL is unset', async () => {
		const result = await parseRouter.parseInput({
			inputStr: 'cc 50',
			botname: 'Telegram',
			locale: 'zh-tw',
		});
		expect(analytics.parseInput).toHaveBeenCalled();
		expect(client.parse).not.toHaveBeenCalled();
		expect(result.text).toBe('local-ok');
	});

	it('routes Telegram allowlisted rolls to worker', async () => {
		client.isEnabled.mockReturnValue(true);
		client.parse.mockResolvedValue({ text: 'remote-ok', type: 'text' });

		const result = await parseRouter.parseInput({
			inputStr: 'cc 50',
			botname: 'Telegram',
			locale: 'zh-tw',
		});

		expect(client.parse).toHaveBeenCalled();
		expect(result.text).toBe('remote-ok');
	});

	it('falls back to local for Discord when worker errors (ops only)', async () => {
		client.isEnabled.mockReturnValue(true);
		client.parse.mockRejectedValue(new Error('ECONNREFUSED'));

		const result = await parseRouter.parseInput({
			inputStr: 'cc 50',
			botname: 'Discord',
			locale: 'zh-tw',
		});

		expect(analytics.parseInput).toHaveBeenCalled();
		expect(result.text).toBe('local-ok');
		expect(result.text).not.toContain('SYSTEM_BUSY');
	});

	it('Phase 3m: Schedule falls back to local on worker error (no system_busy)', async () => {
		client.isEnabled.mockReturnValue(true);
		client.parse.mockRejectedValue(new Error('ECONNREFUSED'));
		analytics.findRollModuleName.mockReturnValue('0-advroll');

		const result = await parseRouter.parseInput({
			inputStr: '1d3',
			botname: 'Schedule',
			locale: 'zh-tw',
		});

		expect(analytics.parseInput).toHaveBeenCalled();
		expect(result.text).toBe('local-ok');
		expect(result.text).not.toContain('SYSTEM_BUSY');
	});

	it('Phase 3q: Telegram falls back to local on worker error (no system_busy spam)', async () => {
		client.isEnabled.mockReturnValue(true);
		client.parse.mockRejectedValue(new Error('ECONNREFUSED'));
		analytics.findRollModuleName.mockReturnValue('2-coc');

		const result = await parseRouter.parseInput({
			inputStr: 'cc 50',
			botname: 'Telegram',
			locale: 'zh-tw',
		});

		expect(analytics.parseInput).toHaveBeenCalled();
		expect(result.text).toBe('local-ok');
		expect(result.text).not.toContain('SYSTEM_BUSY');
	});

	it('Phase 3q: Line falls back to local on needsLocal (no system_busy)', async () => {
		client.isEnabled.mockReturnValue(true);
		client.parse.mockResolvedValue({
			needsLocal: true,
			moduleName: 'token',
			LevelUp: '',
			statue: '',
		});
		analytics.findRollModuleName.mockReturnValue('0-advroll');

		const result = await parseRouter.parseInput({
			inputStr: '1d3',
			botname: 'Line',
			locale: 'zh-tw',
		});

		expect(analytics.parseInput).toHaveBeenCalled();
		expect(result.text).toBe('local-ok');
		expect(result.text).not.toContain('SYSTEM_BUSY');
	});

	it('opt-out: allowLocalFallback false still returns system_busy', async () => {
		client.isEnabled.mockReturnValue(true);
		client.parse.mockRejectedValue(new Error('ECONNREFUSED'));

		const result = await parseRouter.parseInput({
			inputStr: 'cc 50',
			botname: 'Telegram',
			locale: 'zh-tw',
		}, { allowLocalFallback: false });

		expect(result.text).toBe('SYSTEM_BUSY_I18N');
		expect(analytics.parseInput).not.toHaveBeenCalled();
	});

	it('Phase 3j: Discord remotes matched modules even if not on legacy allowlist', async () => {
		client.isEnabled.mockReturnValue(true);
		client.parse.mockResolvedValue({ text: 'remote-ok', type: 'text', _rollWorker: true });
		analytics.findRollModuleName.mockReturnValue('future-new-module');

		const result = await parseRouter.parseInput({
			inputStr: '.futurecmd',
			botname: 'Discord',
			locale: 'zh-tw',
		}, { keepProof: true });

		expect(client.parse).toHaveBeenCalled();
		expect(result.text).toBe('remote-ok');
	});

	it('Phase 3j: Discord unmatched (null module) stays local', async () => {
		client.isEnabled.mockReturnValue(true);
		analytics.findRollModuleName.mockReturnValue(null);

		const result = await parseRouter.parseInput({
			inputStr: 'hello unrelated chat',
			botname: 'Discord',
			locale: 'zh-tw',
		});

		expect(client.parse).not.toHaveBeenCalled();
		expect(analytics.parseInput).toHaveBeenCalled();
		expect(result.text).toBe('local-ok');
	});

	describe('ROLL_WORKER_REMOTE_ONLY', () => {
		const prevRemoteOnly = process.env.ROLL_WORKER_REMOTE_ONLY;
		const prevDenylist = process.env.ROLL_WORKER_DISCORD_DENYLIST;

		afterEach(() => {
			if (prevRemoteOnly === undefined) delete process.env.ROLL_WORKER_REMOTE_ONLY;
			else process.env.ROLL_WORKER_REMOTE_ONLY = prevRemoteOnly;
			if (prevDenylist === undefined) delete process.env.ROLL_WORKER_DISCORD_DENYLIST;
			else process.env.ROLL_WORKER_DISCORD_DENYLIST = prevDenylist;
		});

		it('isRemoteOnlyMode follows env', () => {
			delete process.env.ROLL_WORKER_REMOTE_ONLY;
			expect(parseRouter.isRemoteOnlyMode()).toBe(false);
			process.env.ROLL_WORKER_REMOTE_ONLY = 'true';
			expect(parseRouter.isRemoteOnlyMode()).toBe(true);
		});

		it('disables local fallback on worker error', async () => {
			process.env.ROLL_WORKER_REMOTE_ONLY = 'true';
			client.isEnabled.mockReturnValue(true);
			client.parse.mockRejectedValue(new Error('ECONNREFUSED'));

			const result = await parseRouter.parseInput({
				inputStr: '1d100',
				botname: 'Telegram',
				locale: 'zh-tw',
			});

			expect(result.text).toBe('SYSTEM_BUSY_I18N');
			expect(analytics.parseInput).not.toHaveBeenCalled();
		});

		it('Discord unmatched chat returns empty (no local)', async () => {
			process.env.ROLL_WORKER_REMOTE_ONLY = 'true';
			client.isEnabled.mockReturnValue(true);
			analytics.findRollModuleName.mockReturnValue(null);

			const result = await parseRouter.parseInput({
				inputStr: 'hello unrelated chat',
				botname: 'Discord',
				locale: 'zh-tw',
			});

			expect(client.parse).not.toHaveBeenCalled();
			expect(analytics.parseInput).not.toHaveBeenCalled();
			expect(result.text).toBe('');
		});

		it('denylist-forced local module returns busy (no local)', async () => {
			process.env.ROLL_WORKER_REMOTE_ONLY = 'true';
			process.env.ROLL_WORKER_DISCORD_DENYLIST = 'lang';
			client.isEnabled.mockReturnValue(true);
			analytics.findRollModuleName.mockReturnValue('lang');

			const result = await parseRouter.parseInput({
				inputStr: '.lang help',
				botname: 'Discord',
				locale: 'zh-tw',
			});

			expect(client.parse).not.toHaveBeenCalled();
			expect(analytics.parseInput).not.toHaveBeenCalled();
			expect(result.text).toBe('SYSTEM_BUSY_I18N');
		});

		it('explicit allowLocalFallback true still overrides remote-only', async () => {
			process.env.ROLL_WORKER_REMOTE_ONLY = 'true';
			client.isEnabled.mockReturnValue(true);
			client.parse.mockRejectedValue(new Error('ECONNREFUSED'));

			const result = await parseRouter.parseInput({
				inputStr: '1d100',
				botname: 'Telegram',
				locale: 'zh-tw',
			}, { allowLocalFallback: true });

			expect(analytics.parseInput).toHaveBeenCalled();
			expect(result.text).toBe('local-ok');
		});
	});

	describe('Phase A local HTTP fallback', () => {
		beforeEach(() => {
			client.isLocalEnabled.mockReturnValue(false);
			client.parseLocal.mockReset();
		});

		it('workerError prefers parseLocal when ROLL_STANDBY enabled', async () => {
			client.isEnabled.mockReturnValue(true);
			client.isLocalEnabled.mockReturnValue(true);
			client.parse.mockRejectedValue(new Error('ECONNREFUSED'));
			client.parseLocal.mockResolvedValue({
				text: 'local-http-ok',
				type: 'text',
				_rollWorker: true,
			});

			const result = await parseRouter.parseInput({
				inputStr: 'cc 50',
				botname: 'Telegram',
				locale: 'zh-tw',
			}, { keepProof: true });

			expect(client.parseLocal).toHaveBeenCalled();
			expect(analytics.parseInput).not.toHaveBeenCalled();
			expect(result.text).toBe('local-http-ok');
			expect(result._rollLocalWorker).toBe(true);
			expect(result._rollWorker).toBe(false);
		});

		it('needsLocal stays on main-thread analytics (not parseLocal)', async () => {
			client.isEnabled.mockReturnValue(true);
			client.isLocalEnabled.mockReturnValue(true);
			client.parse.mockResolvedValue({
				needsLocal: true,
				moduleName: 'token',
			});

			const result = await parseRouter.parseInput({
				inputStr: '.token',
				botname: 'Discord',
				locale: 'zh-tw',
			});

			expect(client.parseLocal).not.toHaveBeenCalled();
			expect(analytics.parseInput).toHaveBeenCalled();
			expect(result.text).toBe('local-ok');
		});

		it('localHttp failure falls through to in-process analytics', async () => {
			client.isEnabled.mockReturnValue(true);
			client.isLocalEnabled.mockReturnValue(true);
			client.parse.mockRejectedValue(new Error('ECONNREFUSED'));
			client.parseLocal.mockRejectedValue(new Error('local down'));

			const result = await parseRouter.parseInput({
				inputStr: '1d3',
				botname: 'Telegram',
				locale: 'zh-tw',
			});

			expect(client.parseLocal).toHaveBeenCalled();
			expect(analytics.parseInput).toHaveBeenCalled();
			expect(result.text).toBe('local-ok');
		});

		it('localHttp needsLocal falls through to main-thread', async () => {
			client.isEnabled.mockReturnValue(true);
			client.isLocalEnabled.mockReturnValue(true);
			client.parse.mockRejectedValue(new Error('ECONNREFUSED'));
			client.parseLocal.mockResolvedValue({
				needsLocal: true,
				moduleName: 'token',
			});

			const result = await parseRouter.parseInput({
				inputStr: '.token',
				botname: 'Telegram',
				locale: 'zh-tw',
			}, { keepProof: true });

			expect(client.parseLocal).toHaveBeenCalled();
			expect(analytics.parseInput).toHaveBeenCalled();
			expect(result.text).toBe('local-ok');
			expect(result._rollLocalWorker).toBeUndefined();
		});

		it('when isLocalEnabled false, workerError uses in-process only', async () => {
			client.isEnabled.mockReturnValue(true);
			client.isLocalEnabled.mockReturnValue(false);
			client.parse.mockRejectedValue(new Error('ECONNREFUSED'));

			const result = await parseRouter.parseInput({
				inputStr: '1d3',
				botname: 'Telegram',
				locale: 'zh-tw',
			}, { keepProof: true });

			expect(client.parseLocal).not.toHaveBeenCalled();
			expect(analytics.parseInput).toHaveBeenCalled();
			expect(result._rollLocalWorker).toBeUndefined();
			expect(result.text).toBe('local-ok');
		});
	});

	it.each(['primary', 'standby'])('%s finishes only the nested command and retains worker metadata', async (route) => {
		client.isEnabled.mockReturnValue(true);
		client.isLocalEnabled.mockReturnValue(true);
		const response = {
			needsLocal: true, nestedNeedsLocal: true, nestedInputStr: '.token',
			parentResult: { text: 'parent' }, LevelUp: 'level', statue: 'star',
		};
		if (route === 'primary') client.parse.mockResolvedValueOnce(response);
		else {
			client.parse.mockRejectedValueOnce(Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }));
			client.parseLocal.mockResolvedValueOnce(response);
		}
		analytics.parseInput.mockResolvedValueOnce({ text: '' });
		const result = await parseRouter.parseInput({ inputStr: '.ch atk', botname: 'Telegram' });
		expect(analytics.parseInput).toHaveBeenCalledTimes(1);
		expect(analytics.parseInput).toHaveBeenCalledWith(expect.objectContaining({ inputStr: '.token', skipExp: true }));
		expect(result).toMatchObject({ text: 'parent', LevelUp: 'level', statue: 'star' });
		client.isLocalEnabled.mockReturnValue(false);
	});
});
