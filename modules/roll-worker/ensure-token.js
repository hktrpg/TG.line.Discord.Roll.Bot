"use strict";

const crypto = require('node:crypto');
const path = require('node:path');
const { ensureDefaults, existing } = require('../../utils/env/defaults');
const { parse, requireSafe } = require('../../utils/env/document');
const { openFile } = require('../../utils/env/storage');

const key = 'ROLL_WORKER_TOKEN';

function getDefaultEnvPath() {
	return path.resolve(__dirname, '../../.env');
}

function parseTokenFromEnvContent(content) {
	return existing(parse(content || ''), key) || '';
}

function readTokenFromEnvFile(envPath) {
	return existing(openFile(envPath, { startup: true }).doc, key) || '';
}

// Retain the old export for callers, but an existing token is never rotated.
function upsertEnvToken(token, envPath) {
	const env = {};
	ensureDefaults(envPath, { [key]: () => token }, env);
	requireSafe(env[key] === token, 'ROLL_WORKER_TOKEN 已存在，拒絕覆寫。');
}

function ensureRollWorkerToken(options = {}) {
	const provided = (process.env[key] || '').trim();
	if (provided) return provided;

	const envPath = options.envPath || getDefaultEnvPath();
	if (options.generate === false) {
		const token = readTokenFromEnvFile(envPath);
		if (token) process.env[key] = token;
		return token;
	}

	// Do not start competing gateways with different memory-only tokens.
	// Only use the winning value after the shared file has been verified.
	const created = ensureDefaults(envPath, { [key]: () => crypto.randomBytes(32).toString('hex') });
	if (created.length > 0) {
		const log = options.logger || console;
		const info = log.info || log.log;
		info?.call(log, '[RollWorker] Generated ROLL_WORKER_TOKEN in .env. Share the same credential across gateways.');
	}
	return process.env[key];
}

module.exports = {
	ensureRollWorkerToken,
	readTokenFromEnvFile,
	upsertEnvToken,
	parseTokenFromEnvContent,
	getDefaultEnvPath,
};
