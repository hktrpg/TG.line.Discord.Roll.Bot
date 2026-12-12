"use strict";

const axios = require('axios');
const { attachGatewayAuth } = require('./request-auth');
const { ensureRollWorkerToken } = require('./ensure-token');
const {
	markWorkerUp,
	markWorkerDown,
	startConnectionMonitor,
	stopConnectionMonitor,
	probeWorkerLink,
	getState: getLinkState,
	resetConnectionStatus,
	onWorkerUp,
	startStandbyConnectionMonitor,
	stopStandbyConnectionMonitor,
	probeStandbyLink,
	getStandbyState,
	resetStandbyConnectionStatus,
} = require('./connection-status');
const deferQueue = require('./defer-queue');
const {
	getGatewayLabel,
	gatewayRequestHeaders,
} = require('./gateway-label');

let deferConnectedHooked = false;
function ensureDeferConnectedHook() {
	if (deferConnectedHooked) return;
	deferConnectedHooked = true;
	onWorkerUp(() => deferQueue.onWorkerConnected());
}

const DEFAULT_URL = 'http://127.0.0.1:20612';
// OpenAI / heavy export often exceed 30s; env still overrides.
const DEFAULT_TIMEOUT_MS = 120_000;

/** Quiet link logs under Jest (live suites call parse/health often). */
function linkLogForEnv(logger) {
	if (logger) return logger;
	if (process.env.NODE_ENV === 'test') {
		return { info() {}, warn() {}, error() {}, log() {} };
	}
	return console;
}

function noteTransportOk() {
	const { url } = getConfig();
	markWorkerUp({
		url,
		detail: `request ok | gateway=${getGatewayLabel()}`,
		logger: linkLogForEnv(),
	});
}

function noteTransportDown(error) {
	const { url } = getConfig();
	markWorkerDown({
		url,
		reason: error?.message || String(error || 'unknown'),
		logger: linkLogForEnv(),
	});
}

/** Axios client aborted waiting for /v1/parse — Worker may still be healthy (OpenAI slow). */
function isAxiosTimeoutError(error) {
	const code = String(error?.code || '');
	const msg = String(error?.message || error || '');
	return code === 'ECONNABORTED'
		|| code === 'ETIMEDOUT'
		|| /timeout of \d+ms exceeded/i.test(msg);
}

function noteParseTimeout(error, timeoutMs) {
	const { url } = getConfig();
	const log = linkLogForEnv();
	const warn = typeof log.warn === 'function' ? log.warn.bind(log) : console.warn.bind(console);
	warn(
		`[RollWorkerLink] PARSE_TIMEOUT | ${url}`
		+ ` | ${error?.message || error}`
		+ ` | timeoutMs=${timeoutMs}`
		+ ' | link stays up (Worker busy or upstream slow — often OpenAI)'
	);
}

function getConfig() {
	// When remoting is enabled, load/generate the shared secret from .env so
	// Gateway matches Worker without manual copy-paste on a single machine.
	if ((process.env.ROLL_WORKER_URL || '').trim()
		&& process.env.ROLL_WORKER_ALLOW_NO_TOKEN !== 'true') {
		ensureRollWorkerToken({ generate: true });
	}
	const url = (process.env.ROLL_WORKER_URL || '').trim() || DEFAULT_URL;
	const token = (process.env.ROLL_WORKER_TOKEN || '').trim();
	const timeoutMs = Number.parseInt(process.env.ROLL_WORKER_TIMEOUT_MS || String(DEFAULT_TIMEOUT_MS), 10);
	return {
		url: url.replace(/\/$/, ''),
		token,
		timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
	};
}

/** Standby HTTP fallback (same token / timeout as Primary). */
function getLocalConfig() {
	// Ensure shared secret exists when only Standby URL is configured (SPAWN / dual-worker).
	if ((process.env.ROLL_STANDBY_URL || '').trim()
		&& process.env.ROLL_WORKER_ALLOW_NO_TOKEN !== 'true') {
		ensureRollWorkerToken({ generate: true });
	}
	const url = (process.env.ROLL_STANDBY_URL || '').trim().replace(/\/$/, '');
	const { token, timeoutMs } = getConfig();
	return { url, token, timeoutMs };
}

function isEnabled() {
	return Boolean((process.env.ROLL_WORKER_URL || '').trim());
}

function normalizeWorkerBaseUrl(raw) {
	return String(raw || '').trim().replace(/\/$/, '').toLowerCase();
}

function isLocalEnabled() {
	const standby = normalizeWorkerBaseUrl(process.env.ROLL_STANDBY_URL);
	if (!standby) return false;
	// Same URL as primary is useless for fallback (primary is already down).
	const primary = normalizeWorkerBaseUrl(process.env.ROLL_WORKER_URL);
	if (primary && standby === primary) return false;
	return true;
}

function toSerializableContext(params = {}) {
	return {
		...(params.workerRequestId && { workerRequestId: params.workerRequestId }),
		inputStr: params.inputStr || '',
		groupid: params.groupid || null,
		userid: params.userid || null,
		userrole: params.userrole ?? 1,
		botname: params.botname || null,
		displayname: params.displayname || null,
		channelid: params.channelid || null,
		displaynameDiscord: params.displaynameDiscord || null,
		membercount: params.membercount || 0,
		titleName: params.titleName || '',
		tgDisplayname: params.tgDisplayname || '',
		locale: params.locale || null,
		channelType: params.channelType ?? params.discordMessage?.channel?.type ?? null,
		avatarUrl: params.avatarUrl || null,
		attachmentsMeta: Array.isArray(params.attachmentsMeta) ? params.attachmentsMeta : null,
		replyAttachmentsMeta: Array.isArray(params.replyAttachmentsMeta) ? params.replyAttachmentsMeta : null,
		replyContent: params.replyContent || null,
		...(params.sanityReplyId != null && { sanityReplyId: params.sanityReplyId }),
		storyAttachmentMeta: params.storyAttachmentMeta || null,
		storyGroupNamesMeta: params.storyGroupNamesMeta || null,
		forwardSourceMeta: params.forwardSourceMeta || null,
		chatroomChannelMeta: params.chatroomChannelMeta || null,
		exportMeta: params.exportMeta || null,
		exportHistoryMeta: params.exportHistoryMeta || null,
		clusterHealthMeta: params.clusterHealthMeta || null,
		clusterMemMeta: params.clusterMemMeta || null,
		csvAttachmentMeta: params.csvAttachmentMeta || null,
		fixShardMeta: params.fixShardMeta || null,
		slashDeployMeta: params.slashDeployMeta || null,
		skipExp: Boolean(params.skipExp),
		gatewayBuildInfo: params.gatewayBuildInfo || (
			process.env.ROLL_WORKER_MODE === 'true'
				? null
				: require('../runtime/build-info').getPublic()
		),
		// So Primary can probe Standby version in `.admin state` (Worker has no Standby URL).
		standbyWorkerUrl: params.standbyWorkerUrl || (
			process.env.ROLL_WORKER_MODE === 'true'
				? null
				: (isLocalEnabled() ? getLocalConfig().url : null)
		),
	};
}

/**
 * POST /v1/parse against an explicit Worker base URL.
 * @param {string} baseUrl
 * @param {object} params
 * @param {{ trackPrimaryLink?: boolean, timeoutMs?: number }} [options]
 */
async function parseWithUrl(baseUrl, params, options = {}) {
	const trackPrimaryLink = options.trackPrimaryLink !== false;
	const { token, timeoutMs: defaultTimeoutMs } = getConfig();
	const timeoutMs = (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0)
		? options.timeoutMs
		: defaultTimeoutMs;
	const url = String(baseUrl || '').replace(/\/$/, '');
	if (!url) {
		throw new Error('Roll worker URL missing');
	}
	const headers = {
		'Content-Type': 'application/json',
		...gatewayRequestHeaders({ botname: params?.botname }),
	};
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}

	const body = attachGatewayAuth(toSerializableContext(params), token);
	let response;
	try {
		response = await axios.post(
			`${url}/v1/parse`,
			body,
			{ headers, timeout: timeoutMs, validateStatus: () => true }
		);
	} catch (error) {
		if (trackPrimaryLink) {
			// Timeout ≠ dead Worker (OpenAI/upstream often exceeds ROLL_WORKER_TIMEOUT_MS).
			if (isAxiosTimeoutError(error)) noteParseTimeout(error, timeoutMs);
			else noteTransportDown(error);
		}
		throw error;
	}

	// Transport reached Worker (even 4xx/5xx/needsLocal) — link is up.
	if (trackPrimaryLink) noteTransportOk();

	if (response.status === 503 && response.data?.needsLocal) {
		return {
			needsLocal: true,
			moduleName: response.data.moduleName || undefined,
			// Preserve worker EXPUP side-effects for gateway merge / fallback.
			LevelUp: response.data.LevelUp || '',
			statue: response.data.statue || '',
			nestedNeedsLocal: Boolean(response.data.nestedNeedsLocal),
			nestedInputStr: response.data.nestedInputStr || undefined,
			parentResult: response.data.parentResult || undefined,
		};
	}
	if (response.status < 200 || response.status >= 300) {
		const message = response.data?.error || `Roll worker HTTP ${response.status}`;
		const error = new Error(message);
		error.status = response.status;
		error.body = response.data;
		throw error;
	}
	return response.data;
}

/**
 * @param {object} params
 * @param {{ timeoutMs?: number }} [options]
 */
async function parse(params, options = {}) {
	const { url } = getConfig();
	return parseWithUrl(url, params, { trackPrimaryLink: true, timeoutMs: options.timeoutMs });
}

/**
 * Hybrid fallback: parse on ROLL_STANDBY_URL (does not affect primary link monitor).
 * @param {object} params
 * @param {{ timeoutMs?: number }} [options]
 */
async function parseLocal(params, options = {}) {
	const { url } = getLocalConfig();
	if (!url) {
		throw new Error('ROLL_STANDBY_URL unset');
	}
	return parseWithUrl(url, params, { trackPrimaryLink: false, timeoutMs: options.timeoutMs });
}

/**
 * Loopback-only admin shutdown (Worker exits after drainMs).
 * Server rejects non-loopback callers.
 */
async function requestAdminShutdown(baseUrl, { drainMs = 500 } = {}) {
	const { token, timeoutMs } = getConfig();
	const url = String(baseUrl || '').replace(/\/$/, '');
	if (!url) {
		throw new Error('Roll worker URL missing');
	}
	const headers = {
		'Content-Type': 'application/json',
		...gatewayRequestHeaders(),
	};
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}
	const response = await axios.post(
		`${url}/v1/admin/shutdown`,
		{ drainMs },
		{ headers, timeout: Math.min(timeoutMs, 10_000), validateStatus: () => true }
	);
	if (response.status < 200 || response.status >= 300) {
		const message = response.data?.error || `Roll worker shutdown HTTP ${response.status}`;
		const error = new Error(message);
		error.status = response.status;
		error.body = response.data;
		throw error;
	}
	return response.data;
}

/**
 * Loopback-only admin reload (Worker spawns successor then exits).
 */
async function requestAdminReload(baseUrl, { drainMs = 500 } = {}) {
	const { token, timeoutMs } = getConfig();
	const url = String(baseUrl || '').replace(/\/$/, '');
	if (!url) {
		throw new Error('Roll worker URL missing');
	}
	const headers = {
		'Content-Type': 'application/json',
		...gatewayRequestHeaders(),
	};
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}
	const response = await axios.post(
		`${url}/v1/admin/reload`,
		{ drainMs },
		{ headers, timeout: Math.min(timeoutMs, 10_000), validateStatus: () => true }
	);
	if (response.status < 200 || response.status >= 300) {
		const message = response.data?.error || `Roll worker reload HTTP ${response.status}`;
		const error = new Error(message);
		error.status = response.status;
		error.body = response.data;
		throw error;
	}
	return response.data;
}

/**
 * Probe /health without Bearer (safe for discovery — never leak ROLL_WORKER_TOKEN to strangers).
 * Requires role === 'roll-worker' so a random local {ok:true} listener is not adopted.
 * @param {string} baseUrl
 * @param {{ withAuth?: boolean }} [options] - withAuth true sends Bearer (known worker / state report)
 */
async function healthAt(baseUrl, options = {}) {
	const { token, timeoutMs } = getConfig();
	const url = String(baseUrl || '').replace(/\/$/, '');
	const headers = { ...gatewayRequestHeaders() };
	const withAuth = options.withAuth === true;
	if (withAuth && token) {
		headers.Authorization = `Bearer ${token}`;
	}
	const response = await axios.get(`${url}/health`, {
		headers,
		timeout: Math.min(timeoutMs, 5000),
	});
	const body = response.data;
	if (!withAuth && body && body.ok && body.role && body.role !== 'roll-worker') {
		throw new Error(`unexpected health role: ${body.role}`);
	}
	if (!withAuth && body && body.ok && !body.role) {
		throw new Error('health ok without roll-worker role');
	}
	return body;
}

async function characterAction({ doc, item, locale, botname = 'WWW', workerRequestId } = {}) {
	const { url, token, timeoutMs } = getConfig();
	const headers = {
		'Content-Type': 'application/json',
		...gatewayRequestHeaders({ botname }),
	};
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}

	const body = attachGatewayAuth({ doc, item, locale, botname, ...(workerRequestId && { workerRequestId }) }, token);
	let response;
	try {
		response = await axios.post(
			`${url}/v1/character-action`,
			body,
			{ headers, timeout: timeoutMs, validateStatus: () => true }
		);
	} catch (error) {
		noteTransportDown(error);
		throw error;
	}

	noteTransportOk();

	if (response.status < 200 || response.status >= 300) {
		const message = response.data?.error || `Roll worker HTTP ${response.status}`;
		const error = new Error(message);
		error.status = response.status;
		error.body = response.data;
		throw error;
	}
	return response.data;
}

async function health() {
	const { url, token, timeoutMs } = getConfig();
	const headers = { ...gatewayRequestHeaders() };
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}
	const response = await axios.get(`${url}/health`, { headers, timeout: Math.min(timeoutMs, 5000) });
	return response.data;
}

async function healthLocal() {
	const { url, token, timeoutMs } = getLocalConfig();
	if (!url) {
		throw new Error('ROLL_STANDBY_URL unset');
	}
	const headers = { ...gatewayRequestHeaders() };
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}
	const response = await axios.get(`${url}/health`, { headers, timeout: Math.min(timeoutMs, 5000) });
	return response.data;
}

function beginLinkMonitor(options = {}) {
	if (!isEnabled()) return;
	ensureDeferConnectedHook();
	startConnectionMonitor({
		healthFn: health,
		getUrl: () => getConfig().url,
		intervalMs: options.intervalMs,
		// Default console so boot CONNECTED is visible; quiet under Jest.
		logger: linkLogForEnv(options.logger),
	});
}

function endLinkMonitor() {
	stopConnectionMonitor();
}

async function checkLinkOnce(options = {}) {
	return probeWorkerLink({
		healthFn: health,
		getUrl: () => getConfig().url,
		logger: options.logger,
	});
}

/** Periodic /health for ROLL_STANDBY_URL — failure logs [StandbyLink] DISCONNECTED. */
function beginStandbyLinkMonitor(options = {}) {
	if (!isLocalEnabled()) return;
	startStandbyConnectionMonitor({
		healthFn: healthLocal,
		getUrl: () => getLocalConfig().url,
		intervalMs: options.intervalMs,
		logger: linkLogForEnv(options.logger),
	});
}

function endStandbyLinkMonitor() {
	stopStandbyConnectionMonitor();
}

async function checkStandbyLinkOnce(options = {}) {
	return probeStandbyLink({
		healthFn: healthLocal,
		getUrl: () => getLocalConfig().url,
		logger: options.logger,
	});
}

module.exports = {
	DEFAULT_TIMEOUT_MS,
	isEnabled,
	isLocalEnabled,
	normalizeWorkerBaseUrl,
	getConfig,
	getLocalConfig,
	toSerializableContext,
	parse,
	parseLocal,
	parseWithUrl,
	requestAdminShutdown,
	requestAdminReload,
	characterAction,
	health,
	healthAt,
	healthLocal,
	beginLinkMonitor,
	endLinkMonitor,
	checkLinkOnce,
	beginStandbyLinkMonitor,
	endStandbyLinkMonitor,
	checkStandbyLinkOnce,
	getLinkState,
	getStandbyState,
	resetConnectionStatus,
	resetStandbyConnectionStatus,
	getGatewayLabel,
	isAxiosTimeoutError,
};
