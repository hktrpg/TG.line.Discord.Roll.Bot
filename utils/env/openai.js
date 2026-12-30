'use strict';

// Group by the original 1-based slot, never by position in the active list.
function endpointKey(slot) {
    const start = Math.floor((slot - 1) / 10) * 10 + 1;
    return 'OPENAI_BASEPATH_' + String(start).padStart(2, '0') + '_' + (start + 9);
}

function openAiKeys(env) {
    const result = [];
    if (env.ROLL_WORKER_TEST_NO_OPENAI === 'true') return result;
    for (let slot = 1; slot <= 99; slot++) {
        const apiKey = env['OPENAI_SECRET_' + slot];
        if (!apiKey) continue;
        const group = endpointKey(slot);
        const endpoint = env[group] ? group : env.OPENAI_BASEPATH ? 'OPENAI_BASEPATH' : 'default';
        const baseURL = env[group] || env.OPENAI_BASEPATH || 'https://api.openai.com/v1';
        result.push({ slot, endpoint, apiKey, baseURL });
    }
    return result;
}

// Never include key fragments, URLs (which can contain credentials) or raw env values.
function describeRoutes(keys) {
    return keys.map(({ slot, endpoint }) => '#' + slot + '→' + endpoint).join(', ') || 'none';
}

module.exports = { endpointKey, openAiKeys, describeRoutes };
