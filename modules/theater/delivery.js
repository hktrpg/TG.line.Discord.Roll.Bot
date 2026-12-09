'use strict';
const { randomBytes } = require('node:crypto');
const mongoose = require('mongoose');

const token = () => randomBytes(24).toString('hex');
const enabled = () => process.env.THEATER_CHANNELS_ENABLED === 'true';
const active = () => ({ expires: { $gt: new Date() } });
const collections = (db) => ({
    rooms: db.collection('theaterRooms'),
    targets: db.collection('theaterTargets'),
    jobs: db.collection('theaterJobs'),
});

async function bindChannel(
    { botname, groupid, channelid, titleName, userrole, userid, code },
    db = mongoose.connection.db,
) {
    if (!enabled() || !db) return '劇場傳圖尚未啟用。';
    const ids = {
        Telegram: /^-\d+$/,
        Discord: /^\d+$/,
        Line: /^[CR][\da-f]{32}$/i,
        Whatsapp: /^[\d-]+@g\.us$/,
    };
    const channel = String(botname === 'Discord' ? channelid : groupid);
    if (!groupid || !Object.hasOwn(ids, botname) || !ids[botname].test(channel))
        return '請在支援的群組或頻道操作。';
    const operators = {
        Line: process.env.THEATER_LINE_OPERATORS,
        Whatsapp: process.env.THEATER_WHATSAPP_OPERATORS,
    };
    const permitted = Object.hasOwn(operators, botname)
        ? Boolean(userid) && (operators[botname] || '').split(/[,\s]+/).includes(String(userid))
        : [3, 4].includes(userrole) || (botname === 'Discord' && userrole === 2);
    if (!permitted) return '需要群組管理權限。LINE 和 WhatsApp 需由指定操作員配對。';
    const { rooms, targets } = collections(db);
    const topic = botname === 'Telegram' && channelid ? Number(channelid) : null;
    if (topic !== null && (!Number.isSafeInteger(topic) || topic <= 0)) return '話題編號無效。';
    const suffix = topic ? '/' + topic : '';
    const id = botname + '/' + channel + suffix;
    if (/^off$/i.test(code)) {
        await targets.deleteOne({ _id: id });
        return '已解除這個頻道的劇場配對。';
    }
    if (!/^[a-f\d]{16}$/i.test(code || '')) return '請輸入 .admin theater 配對碼 或 .admin theater off';
    const room = await rooms.findOneAndUpdate(
        { pair: code.toLowerCase(), pairExpires: { $gt: new Date() }, ...active() },
        { $unset: { pair: '', pairExpires: '' } },
        { projection: { expires: 1 } },
    );
    if (!room) return '配對碼已過期或已使用，請在劇場取得新碼。';
    await targets.replaceOne(
        { _id: id },
        {
            key: token(),
            channel,
            platform: botname,
            topic,
            label: (titleName ? String(titleName).slice(0, 60) + ' · ' : '') + channel + suffix,
            room: room._id,
            expires: room.expires,
        },
        { upsert: true },
    );
    return (
        '已允許此劇場傳圖到本頻道，配對有效至 ' +
        room.expires.toISOString() +
        '。輸入 .admin theater off 可解除配對。'
    );
}

function lineOrigin() {
    const url = new URL(process.env.THEATER_PUBLIC_ORIGIN);
    if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
    )
        throw new Error('origin');
    return url.origin;
}

async function sendImage(target, job, request = fetch) {
    const { platform, channel } = target;
    let body, url;
    const headers = {};
    if (platform === 'Line') {
        const src = lineOrigin() + '/api/theater/image/' + job.media;
        headers.Authorization = 'Bearer ' + process.env.LINE_CHANNEL_ACCESSTOKEN;
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({
            to: channel,
            messages: [{ type: 'image', originalContentUrl: src, previewImageUrl: src }],
        });
        url = 'https://api.line.me/v2/bot/message/push';
    } else {
        const image = new Blob([Buffer.from(job.image, 'base64')], { type: 'image/jpeg' });
        body = new FormData();
        if (platform === 'Telegram') {
            body.set('chat_id', channel);
            if (target.topic) body.set('message_thread_id', String(target.topic));
            body.set('photo', image, 'scene.jpg');
            url = 'https://api.telegram.org/bot' + process.env.TELEGRAM_CHANNEL_SECRET + '/sendPhoto';
        } else if (platform === 'Discord') {
            body.set('files[0]', image, 'scene.jpg');
            headers.Authorization = 'Bot ' + process.env.DISCORD_CHANNEL_SECRET;
            url = 'https://discord.com/api/v10/channels/' + encodeURIComponent(channel) + '/messages';
        } else throw new Error('platform');
    }
    const res = await request(url, {
        method: 'POST',
        body,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw Object.assign(new Error('platform response'), { status: res.status });
    const data = await res.json();
    if ((platform === 'Telegram' && !data.result?.message_id) || (platform === 'Discord' && !data.id))
        throw new Error('missing receipt');
}

async function dispatch(db, platform, send = sendImage) {
    const { jobs, targets, rooms } = collections(db);
    const job = await jobs.findOneAndUpdate(
        { platform, state: 'queued', deadline: { $gt: new Date() } },
        { $set: { state: 'sending', started: new Date() } },
        { sort: { deadline: 1 } },
    );
    if (!job) return;
    // Registration and channel consent can both be revoked while the job is queued.
    const target = job.accountId
        ? await require('./account').cardTarget(db, job.accountId, job.target)
        : await targets.findOne({ key: job.target, room: job.room, platform, ...active() });
    const room = await rooms.findOne({ _id: job.room, ...active() }, { projection: { _id: 1 } });
    let state = 'failed',
        reason = '配對已解除或劇場已關閉。';
    if (room && target?.platform === platform && (!job.accountId || target.channel === job.channelId)) {
        try {
            await send(target, job);
            state = 'sent';
            reason = '平台已接受圖片。';
        } catch (error) {
            state = error.status >= 400 && error.status < 500 ? 'failed' : 'unknown';
            reason =
                state === 'failed'
                    ? '平台拒絕傳圖（HTTP ' + error.status + '）。請檢查頻道權限或額度。'
                    : '未收到平台確認，請先查看頻道。';
        }
    }
    const update = { $set: { state, reason } };
    if (platform !== 'Line' || state === 'failed') update.$unset = { image: '' };
    await jobs.updateOne({ _id: job._id }, update);
}

const started = new Set();
function startDelivery(platform, send) {
    if (!enabled() || started.has(platform)) return;
    started.add(platform);
    let warned = false;
    async function poll() {
        try {
            if (mongoose.connection.readyState === 1) await dispatch(mongoose.connection.db, platform, send);
            warned = false;
        } catch {
            if (!warned) console.warn('[theater] delivery database unavailable for', platform);
            warned = true;
        } finally {
            setTimeout(poll, 2500).unref();
        }
    }
    void poll();
}

module.exports = {
    token,
    active,
    enabled,
    collections,
    bindChannel,
    dispatch,
    sendImage,
    lineOrigin,
    startDelivery,
};
