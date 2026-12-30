"use strict";

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
	ensureRollWorkerToken,
	readTokenFromEnvFile,
	upsertEnvToken,
	parseTokenFromEnvContent,
} = require('../modules/roll-worker/ensure-token');

describe('ensureRollWorkerToken', () => {
	let tmpDir;
	let envPath;
	let prevToken;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-token-'));
		envPath = path.join(tmpDir, '.env');
		prevToken = process.env.ROLL_WORKER_TOKEN;
		delete process.env.ROLL_WORKER_TOKEN;
	});

	afterEach(() => {
		if (prevToken === undefined) delete process.env.ROLL_WORKER_TOKEN;
		else process.env.ROLL_WORKER_TOKEN = prevToken;
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it('returns existing process.env token without writing', () => {
		process.env.ROLL_WORKER_TOKEN = 'already-set';
		const token = ensureRollWorkerToken({ envPath, generate: true });
		expect(token).toBe('already-set');
		expect(fs.existsSync(envPath)).toBe(false);
	});

	it('loads token from .env when process.env is empty', () => {
		fs.writeFileSync(envPath, 'FOO=1\nROLL_WORKER_TOKEN=from-file\nBAR=2\n', 'utf8');
		const token = ensureRollWorkerToken({ envPath, generate: true });
		expect(token).toBe('from-file');
		expect(process.env.ROLL_WORKER_TOKEN).toBe('from-file');
	});

	it('generates and persists a new token when missing', () => {
		const logs = [];
		const token = ensureRollWorkerToken({
			envPath,
			generate: true,
			logger: { info: (m) => logs.push(m), warn: () => {}, log: () => {} },
		});
		expect(token).toMatch(/^[a-f0-9]{64}$/);
		expect(process.env.ROLL_WORKER_TOKEN).toBe(token);
		expect(readTokenFromEnvFile(envPath)).toBe(token);
		expect(logs.some((m) => /Generated ROLL_WORKER_TOKEN/.test(m))).toBe(true);
	});

	it('does not generate when generate=false', () => {
		const token = ensureRollWorkerToken({ envPath, generate: false });
		expect(token).toBe('');
		expect(fs.existsSync(envPath)).toBe(false);
	});

	it('does not publish an unverified temporary token on persistence failure', () => {
		const badPath = path.join(tmpDir, 'missing-dir', '.env');
		const info = jest.fn();
		expect(() => ensureRollWorkerToken({ envPath: badPath, logger: { info } })).toThrow();
		expect(info).not.toHaveBeenCalled();
		expect(process.env.ROLL_WORKER_TOKEN).toBeUndefined();
	});

	it('never overwrites a saved token and supports quoted values and inline comments', () => {
		const source = '# keep\r\nMONGO=url\r\nexport ROLL_WORKER_TOKEN="old#1" # note\r\n';
		fs.writeFileSync(envPath, source, 'utf8');
		expect(() => upsertEnvToken('new-secret', envPath)).toThrow(/拒絕覆寫/);
		expect(parseTokenFromEnvContent(source)).toBe('old#1');
		expect(ensureRollWorkerToken({ envPath })).toBe('old#1');
		expect(fs.readFileSync(envPath, 'utf8')).toBe(source);
	});

	it.each(['ROLL_WORKER_TOKEN=', 'ROLL_WORKER_TOKEN=a\nROLL_WORKER_TOKEN=b',
		'HKTRPG_OFF__ROLL_WORKER_TOKEN=stored', 'roll_worker_token=wrong-case'])(
		'preserves conflicting settings without generating a token (%#)', (source) => {
			fs.writeFileSync(envPath, source, 'utf8');
			expect(() => ensureRollWorkerToken({ envPath })).toThrow();
			expect(process.env.ROLL_WORKER_TOKEN).toBeUndefined();
			expect(fs.readFileSync(envPath, 'utf8')).toBe(source);
		}
	);
});
