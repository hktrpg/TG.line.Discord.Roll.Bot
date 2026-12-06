'use strict';

const { limitRaterApi, rejectIfApiRateLimited } = require('../limits');
const { i18n, resolveWwwLocale } = require('../locale');
const { MESSAGE_SPLITOR, channelKeyword, jsonEscape } = require('../dice-input');

async function handleApiRequest(req, res, { skipIpLimit = false } = {}) {
    if (!process.env.API) {
        return;
    }
    if (!skipIpLimit && await limitRaterApi(req.ip)) {
        if (!res.headersSent) {
            res.status(429).end();
        }
        return;
    }

    if (
        !req || !req.query || !req.query.msg
    ) {
        res.writeHead(200, { 'Content-type': 'application/json' });
        res.end(String.raw`{"message":"welcome to HKTRPG API.\n To use, please enter the content in query: msg \n like https://api.hktrpg.com?msg=1d100\n command bothelp for tutorials."}`);
        return;
    }

    let ip = req.headers['x-forwarded-for'] ||
        req.socket.remoteAddress ||
        null;
    // Prefer first hop when multiple proxies append to X-Forwarded-For
    if (typeof ip === 'string' && ip.includes(',')) {
        ip = ip.split(',')[0].trim();
    }
    if (ip && ip !== req.ip && await limitRaterApi(ip)) {
        if (!res.headersSent) {
            res.status(429).end();
        }
        return;
    }
    const analytics = require('../../modules/analytics');
    const parseRouter = require('../../modules/roll-worker/parse-router');
    let rplyVal = {};
    let trigger = '';
    let mainMsg = req.query.msg.match(MESSAGE_SPLITOR); // 定義輸入字串
    if (mainMsg && mainMsg[0])
        trigger = mainMsg[0].toString().toLowerCase(); // 指定啟動詞在第一個詞&把大階強制轉成細階

    // Same findRollList gate as WWW socket / Line/TG: chatter must not hit Worker / parse EXP.
    if (!parseRouter.shouldSkipLocalFindRollList('Api')) {
        const target = await analytics.findRollList(
            req.query.msg ? req.query.msg.match(MESSAGE_SPLITOR) : null
        );
        if (!target) {
            res.writeHead(200, { 'Content-type': 'application/json' });
            res.end(String.raw`{"message":""}`);
            return;
        }
    }

    const locale = resolveWwwLocale(req);
    const t = i18n.createTranslator(locale);

    // 訊息來到後, 會自動跳到analytics.js進行骰組分析
    // 如希望增加修改骰組,只要修改analytics.js的條件式 和ROLL內的骰組檔案即可,然後在HELP.JS 增加說明.
    if (channelKeyword != '' && trigger == channelKeyword.toString().toLowerCase()) {
        rplyVal = await parseRouter.parseInput({
            inputStr: mainMsg.join(' '),
            botname: "Api",
            locale,
            t
        });
    } else {
        if (channelKeyword == '') {
            rplyVal = await parseRouter.parseInput({
                inputStr: mainMsg.join(' '),
                botname: "Api",
                locale,
                t
            });
        }
    }

    if (rplyVal?.deferred) {
        res.writeHead(200, { 'Content-type': 'application/json' });
        res.end(String.raw`{"message":"","deferred":true}`);
        return;
    }
    if (!rplyVal || !rplyVal.text) rplyVal.text = '';
    res.writeHead(200, { 'Content-type': 'application/json' });
    res.end(`{"message":"${jsonEscape(rplyVal.text)}"}`);
    return;
}

function mount(www) {
    www.get('/api', async (req, res) => {
        if (await rejectIfApiRateLimited(req, res)) return;
        await handleApiRequest(req, res, { skipIpLimit: true });
    });
}

module.exports = {
    hosts: ['api', 'api2'],
    reserved: ['/api'],
    root: handleApiRequest,
    mount
};
