'use strict';

const { RateLimiterMemory } = require('rate-limiter-flexible');
const { createRateLimitReject } = require('../utils/security');
const { getWwwT } = require('./locale');

const rateLimitConfig = {
    chatRoom: { points: 90, duration: 60 },
    card: { points: 300, duration: 60 }, // Increased from 120 to 300 for better testing experience
    cardRead: { points: 500, duration: 60 }, // Separate limit for read operations (public cards, list info)
    api: { points: 10_000, duration: 10 },
    // Bus speak/shortcut hit external KMB API — keep much tighter than generic api
    busSpeak: { points: 60, duration: 60 },
    patreon: { points: 30, duration: 60 }  // Stricter for key-based endpoints
};

// Named instances so CodeQL can track RateLimiterMemory.consume(req.ip)
const apiRateLimiter = new RateLimiterMemory(rateLimitConfig.api);
const patreonRateLimiter = new RateLimiterMemory(rateLimitConfig.patreon);
const rateLimits = {
    chatRoom: new RateLimiterMemory(rateLimitConfig.chatRoom),
    card: new RateLimiterMemory(rateLimitConfig.card),
    cardRead: new RateLimiterMemory(rateLimitConfig.cardRead),
    api: apiRateLimiter,
    busSpeak: new RateLimiterMemory(rateLimitConfig.busSpeak),
    patreon: patreonRateLimiter
};

const checkRateLimit = async (type, address) => {
    try {
        await rateLimits[type].consume(address);
        return false;
    } catch {
        return true;
    }
};

const rejectIfApiRateLimited = createRateLimitReject(apiRateLimiter);
const rejectIfPatreonRateLimited = createRateLimitReject(patreonRateLimiter, {
    json: true,
    getTranslator: getWwwT
});

async function limitRaterChatRoom(address) {
    return await checkRateLimit('chatRoom', address);
}

async function limitRaterCard(address) {
    return await checkRateLimit('card', address);
}

async function limitRaterCardRead(address) {
    return await checkRateLimit('cardRead', address);
}

async function limitRaterApi(address) {
    return await checkRateLimit('api', address);
}

module.exports = { checkRateLimit, rejectIfApiRateLimited, rejectIfPatreonRateLimited, limitRaterChatRoom, limitRaterCard, limitRaterCardRead, limitRaterApi };
