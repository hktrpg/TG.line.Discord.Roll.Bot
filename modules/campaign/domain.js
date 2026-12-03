'use strict';

const { randomBytes, createHash } = require('node:crypto');

const WEEK = 7 * 24 * 60 * 60 * 1000;
const BUILTINS = [
    { _id: 'lantern', title: '油燈下的線索', era: '1920年代', mood: '懸疑', tension: 2 },
    { _id: 'footsteps', title: '午夜追逐', era: '1920年代', mood: '懸疑', tension: 5 },
    { _id: 'hearth', title: '旅人營火', era: '奇幻', mood: '平靜', tension: 1 },
    { _id: 'signal', title: '失聯訊號', era: '未來', mood: '不安', tension: 4 }
];

class JournalError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function check(ok, status, message) {
    if (!ok) throw new JournalError(status, message);
}
function field(value, max = 100, required = true) {
    check(typeof value === 'string' || (!required && value == null), 400, '欄位格式錯誤');
    const result = (value || '').trim();
    check(result.length <= max && (!required || result), 400, '請檢查欄位長度及必填資料');
    return result;
}
function choice(value, choices) {
    check(choices.includes(value), 400, '選項無效');
    return value;
}
function inviteCode() {
    return randomBytes(18).toString('base64url');
}
function digest(value) {
    return createHash('sha256').update(field(value, 80)).digest('hex');
}
function rankTracks(tracks, era, mood, tension) {
    return tracks
        .map((track) => {
            const tags = Number(track.era === era) + Number(track.mood === mood);
            return {
                ...track,
                exact: tags === 2 && track.tension === tension,
                score: tags * 10 - Math.abs(track.tension - tension)
            };
        })
        .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}
function publicCampaign(campaign, sessions) {
    return {
        name: campaign.name,
        system: campaign.system,
        cover: campaign.cover,
        status: campaign.status,
        characters: campaign.characters.filter((c) => c.shared).map((c) => ({ name: c.name, bio: c.bio })),
        sessions: sessions
            .filter((s) => s.publicRecap && s.published)
            .map((s) => ({
                title: s.title,
                date: s.date,
                recap: s.published
            }))
    };
}
function timestamp(text) {
    const parts = text.replace(',', '.').split(':').map(Number);
    return Math.round(parts.reduce((total, part) => total * 60 + part, 0) * 1000);
}
function parseCaptions(raw, fallback) {
    const result = [];
    for (const block of raw
        .replace(/^\uFEFF/, '')
        .replaceAll('\r', '')
        .split(/\n[ \t]*\n/)) {
        const lines = block.split('\n');
        const timing = lines.findIndex((line) => line.includes('-->'));
        if (timing === -1) continue;
        const match = /^((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})/.exec(
            lines[timing]
        );
        check(match, 400, '字幕時間碼無效');
        const start = timestamp(match[1]),
            end = timestamp(match[2]);
        const body = lines
            .slice(timing + 1)
            .join(' ')
            .trim();
        const speaker = /^<v(?:\.[^ >]+)?\s+([^>]+)>/.exec(body);
        const text = body.replaceAll(/<[^>]*>/g, '').trim();
        if (text)
            result.push({ start, end, speaker: field(speaker?.[1] || fallback), text: field(text, 8000) });
        check(
            Number.isSafeInteger(start) &&
                Number.isSafeInteger(end) &&
                end >= start &&
                end <= 24 * 3600 * 1000 &&
                result.length <= 50_000,
            400,
            '字幕長度或時間碼無效'
        );
    }
    check(result.length, 400, '找不到有效字幕');
    return result;
}
function collections(db) {
    return Object.fromEntries(
        ['campaigns', 'sessions', 'notes', 'media', 'cues', 'music', 'live', 'budget'].map((name) => [
            name,
            db.collection('journal_' + name)
        ])
    );
}
async function ensureIndexes(db) {
    const c = collections(db);
    await Promise.all([
        c.campaigns.createIndex({ members: 1 }),
        c.sessions.createIndex({ campaign: 1, date: -1 }),
        c.media.createIndex({ session: 1, expires: 1 }),
        c.media.createIndex({ state: 1, lease: 1 }),
        c.media.createIndex({ expires: 1 }),
        c.sessions.createIndex({ recapState: 1, lease: 1 }),
        c.sessions.createIndex({ autoRecapAt: 1 }, { sparse: true }),
        c.cues.createIndex({ session: 1, start: 1 }),
        c.live.createIndex({ session: 1 }, { unique: true }),
        c.sessions.createIndex({ 'pair.hash': 1 }, { sparse: true }),
        c.campaigns.createIndex({ 'invite.hash': 1 }, { sparse: true }),
        c.music.createIndex({ campaign: 1 })
    ]);
}
module.exports = {
    WEEK,
    BUILTINS,
    JournalError,
    check,
    field,
    choice,
    inviteCode,
    digest,
    rankTracks,
    publicCampaign,
    parseCaptions,
    collections,
    ensureIndexes
};
