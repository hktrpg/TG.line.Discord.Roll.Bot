'use strict';

const { randomUUID } = require('node:crypto');
const worker = require('../roll-worker/client');
const { runCharacterAction } = require('../roll-worker/character-action');
const queue = require('../roll-worker/defer-queue');
const i18n = require('../i18n/i18n.js');

function deferOrBusy(reason, params, replyTarget) {
    if (replyTarget && queue.isDeferBusyActive()) {
        queue.startDrainMonitor();
        if (queue.enqueue({ reason, jobType: 'characterAction', params, replyTarget }).ok) {
            return { characterResult: null, rplyVal: { deferred: true, text: '', type: 'text' } };
        }
    }
    return busyReply(params.locale);
}

function busyReply(locale) {
    const t = i18n.createTranslator(locale || i18n.DEFAULT_LOCALE);
    return { characterResult: null, rplyVal: { text: t('common.errors.system_busy'), type: 'text' } };
}

function safeToRetry(error) {
    return queue.isPreFlightConnectError(error) || queue.isWorkerAdmissionError(error);
}

async function resolveCharacterAction({ doc, item, locale, botname = 'WWW', replyTarget = null } = {}) {
    const params = { doc, item, locale, botname, workerRequestId: randomUUID() };
    if (!worker.isEnabled()) {
        if (process.env.ROLL_WORKER_REMOTE_ONLY === 'true') return deferOrBusy('remoteOnlyMisconfig', params, replyTarget);
        return runCharacterAction({ doc, item, locale, botname });
    }
    try {
        return await worker.characterAction(params);
    } catch (error) {
        if (safeToRetry(error)) return deferOrBusy('transport', params, replyTarget);
        console.warn('[Web Server] character-action outcome unknown; stopping replay:', error.message);
        if (!queue.isDeferBusyActive()) return busyReply(locale);
        return { characterResult: null, rplyVal: { text: '', type: 'text' } };
    }
}

async function replayCharacterAction(job) {
    try {
        return await worker.characterAction(job.params);
    } catch (error) {
        if (safeToRetry(error)) return { deferred: true };
        console.warn('[Web Server] queued character-action outcome unknown; stopping replay:', error.message);
        return { characterResult: null, rplyVal: null };
    }
}

module.exports = { resolveCharacterAction, replayCharacterAction };
