"use strict";

/**
 * Mongo-backed dark-rolling GM list for gateways (avoids stale process RAM after Worker updates).
 */
const CACHE_TTL_MS = 30_000;
let cache = { at: 0, list: null };

async function loadAll() {
	const now = Date.now();
	if (cache.list && (now - cache.at) < CACHE_TTL_MS) {
		return cache.list;
	}
	try {
		const records = require('../db/records');
		const list = await records.get('trpgDarkRolling');
		cache = { at: now, list: Array.isArray(list) ? list : [] };
		return cache.list;
	} catch (error) {
		console.error('[DarkRolling] Failed to load from Mongo:', error?.message || error);
		return cache.list || [];
	}
}

async function getGroupGms(groupid) {
	if (!groupid || !process.env.mongoURL) return [];
	const list = await loadAll();
	const groupInfo = list.find(data => data.groupid == groupid);
	return groupInfo?.trpgDarkRollingfunction || [];
}

// Check the current membership before disclosing a private roll. A failed
// database read must propagate so pending delivery can retry safely.
async function getCurrentGroupGms(groupid) {
	if (!groupid || !process.env.mongoURL) return [];
	const { trpgDarkRolling } = require('../db/schema');
	const group = await trpgDarkRolling.findOne({ groupid: String(groupid) }, { trpgDarkRollingfunction: 1, activeGmId: 1 }).lean();
	const registered = group?.trpgDarkRollingfunction || [];
	// A removed GM must never cause the roll to be sent to everybody.
	return group?.activeGmId ? registered.filter(gm => gm.userid === group.activeGmId) : registered;
}

function invalidateCache() {
	cache = { at: 0, list: null };
}

module.exports = {
	getGroupGms,
	getCurrentGroupGms,
	invalidateCache,
	loadAll,
};
