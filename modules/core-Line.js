'use strict';
if (!process.env.LINE_CHANNEL_ACCESSTOKEN || !process.env.LINE_CHANNEL_SECRET) {
	return;
}
const port = process.env.LINEPORT || 20_831;
const fs = require('fs');
const { randomUUID } = require('node:crypto');
const https = require('https');
const http = require('http');
const line = require('@line/bot-sdk');
const candle = require('../modules/misc/candleDays.js');
const mainLine = Boolean(process.env.DISCORD_CHANNEL_SECRET);
const lineAgenda = Boolean(process.env.LINE_AGENDA)
const agenda = require('../modules/runtime/schedule');
exports.analytics = require('./analytics');
const parseRouter = require('./roll-worker/parse-router');
const deferQueue = require('./roll-worker/defer-queue');
const darkRolling = require('./roll-worker/dark-rolling');
const EXPUP = require('./chat/level').EXPUP || function () {};

const MESSAGE_SPLITOR = (/\S+/ig);
const SIX_MONTH = 30 * 24 * 60 * 60 * 1000 * 6;
const rollText = require('./chat/getRoll').rollText;
// create LINE SDK config from env variables
const config = {
	channelAccessToken: process.env.LINE_CHANNEL_ACCESSTOKEN,
	channelSecret: process.env.LINE_CHANNEL_SECRET,
};
const courtMessage = require('./chat/logs').courtMessage || function () {};
// create LINE SDK client (CommonJS format for v10.x)
const channelKeyword = process.env.DISCORD_CHANNEL_KEYWORD || "";
const client = new line.messagingApi.MessagingApiClient(config);
if (process.env.THEATER_CHANNELS_ENABLED === 'true') require('./theater/delivery').startDelivery('Line');
const newMessage = require('./chat/message');
const i18n = require('./i18n/i18n.js');

// Helper function to get user profile based on context
async function getUserProfile(event, userid) {
	try {
		// Validate userid before making API calls
		if (!userid || userid.trim() === '') {
			console.error(`[Line] getProfile error: Invalid userId provided (${userid})`);
			return null;
		}

		let profile;
		if (event.source.groupId) {
			profile = await client.getGroupMemberProfile(event.source.groupId, userid);
		} else if (event.source.roomId) {
			profile = await client.getRoomMemberProfile(event.source.roomId, userid);
		} else {
			profile = await client.getProfile(userid);
		}
		return profile;
	} catch (error) {
		if (error.status === 404) {
			console.error(`[Line] getProfile error: User profile not accessible (${userid})`);
		} else {
			console.error(`[Line] getProfile error: ${error.status} - ${error.message} (userId: ${userid})`);
		}
		return null;
	}
}

// Export for testing
if (process.env.NODE_ENV === 'test') {
	exports.getUserProfile = getUserProfile;
}
// create Express app
// about Express itself: https://expressjs.com/
const app = require('./core-www.js').app;

// register a webhook handler with middleware
// about the middleware, please refer to doc
app.post('/', line.middleware(config), async (req, res) => {
	try {
		const result = await Promise.all(req.body.events.map(handleEvent));
		res.json(result);
	} catch (error) {
		console.error('[Line] Event processing error:', error.message);
		res.status(500).end();
	}
});

// Add error handling middleware for signature validation failures
app.use((error, req, res, next) => {
	if (error.message && (error.message.includes('signature') || error.message.includes('no signature'))) {
		console.error('[Line] Webhook signature verification failed:', error.message);
		return res.status(401).json({ error: 'Invalid signature' });
	}
	next(error);
});

// Global error handler for this module
app.use((error, req, res) => {
	//console.error('Unhandled error in LINE webhook:', error.message);
	// Check if res is a valid Express response object
	if (res && typeof res.status === 'function') {
		res.status(500).json({ error: 'Internal server error' });
	} else {
		//console.error('LINE webhook error handler: Invalid response object');
	}
});
// event handler
process.on("Line", message => {
	if (!message.text || !mainLine) return;
	SendToId(message.target.id, message.text);
	return;
});

let handleEvent = async function (event) {
	try {
		let inputStr = (event.message && event.message.text) ? event.message.text : "";

		let trigger = "";
		let roomorgroupid = event.source.groupId || event.source.roomId || '';
		let mainMsg = (inputStr) ? inputStr.match(MESSAGE_SPLITOR) : {}; //定義輸入字串
		if (mainMsg && mainMsg[0]) {
			trigger = mainMsg[0].toString().toLowerCase();
		}
		//指定啟動詞在第一個詞&把大階強制轉成細階
		let privatemsg = 0;

	(function privateMsg() {
		if (/^dr$/i.test(trigger) && mainMsg && mainMsg[1]) {
			privatemsg = 1;
			inputStr = inputStr.replace(/^dr\s+/i, '');
		}
		if (/^ddr$/i.test(trigger) && mainMsg && mainMsg[1]) {
			privatemsg = 2;
			inputStr = inputStr.replace(/^ddr\s+/i, '');
		}
		if (/^dddr$/i.test(trigger) && mainMsg && mainMsg[1]) {
			privatemsg = 3;
			inputStr = inputStr.replace(/^dddr\s+/i, '');
		}
	})();
	if (event.type !== 'message' || event.message.type !== 'text') {
		if (event.type == "join" && roomorgroupid) {
			// 新加入群組時, 傳送MESSAGE
			console.log("[Line] Line joined");
			replyMessagebyReplyToken(event, await newMessage.joinMessage({
				groupid: roomorgroupid,
				botname: 'Line'
			}));
		}
		await nonDice(event);
		return null;
	}
	let target = true;
	if (inputStr && !parseRouter.shouldSkipLocalFindRollList('Line')) {
		target = await exports.analytics.findRollList(inputStr.match(MESSAGE_SPLITOR));
	}
	if (!target) {
		await nonDice(event);
		return null;
	}
	let userid = event.source.userId || '',
		displayname = '',
		titleName = '';
	if (userid) {
		const profile = await getUserProfile(event, userid);
		displayname = (profile && profile.displayName) ? profile.displayName : '';
	}

	if (event.source && event.source.groupId) {
		try {
			let gpProfile = await client.getGroupSummary(roomorgroupid);
			titleName = (gpProfile && gpProfile.groupName) ? gpProfile.groupName : '';
		} catch {
			//
		}
	}

	const locale = await i18n.resolveLocale({ groupid: roomorgroupid, userid, botname: 'Line' });
	const t = i18n.createTranslator(locale);
	let rplyVal = {};
	let didParse = false;
	// replyToken expires quickly — drain uses Push API (SendToId), not replyToken.
	const gms = privatemsg > 1 ? await darkRolling.getCurrentGroupGms(roomorgroupid) : [];
	const lineReplyTarget = {
		botname: 'Line',
		targetId: roomorgroupid || userid,
		chatId: roomorgroupid || userid,
		privatemsg,
		lineGmIds: gms.map(gm => gm.userid),
		userid,
	};
	if (channelKeyword != '' && trigger == channelKeyword.toString().toLowerCase()) {
		//mainMsg.shift()
		rplyVal = await parseRouter.parseInput({
			inputStr: inputStr,
			groupid: roomorgroupid,
			userid: userid,
			// LINE Messaging API has no group-admin role endpoint → keep legacy admin.
			userrole: 3,
			botname: "Line",
			displayname: displayname,
			titleName: titleName,
			locale,
			t
		}, { replyTarget: lineReplyTarget });
		didParse = true;
	} else {
		if (channelKeyword == '') {
			rplyVal = await parseRouter.parseInput({
				inputStr: inputStr,
				groupid: roomorgroupid,
				userid: userid,
				userrole: 3,
				botname: "Line",
				displayname: displayname,
				titleName: titleName,
				locale,
				t
			}, { replyTarget: lineReplyTarget });
			didParse = true;
		}
	}

	if (rplyVal?.deferred) return;

	if (rplyVal.sendNews) sendNewstoAll(rplyVal);
	//LevelUp功能
	if (rplyVal.myspeck) {
		return await __sendMeMessage({ event, rplyVal, roomorgroupid });
	}
	if (!rplyVal.text && !rplyVal.LevelUp) {
		// parseInput already runs EXPUP — only nonDice when keyword gate skipped parse.
		if (!didParse) {
			await nonDice(event);
		}
		return;
	}
	if (process.env.mongoURL && rplyVal.text && await newMessage.newUserChecker(userid, "Line")) {
		SendToId(userid, await newMessage.firstTimeMessage({
			userid,
			groupid: roomorgroupid,
			botname: 'Line',
			locale
		}));
	}

	if (roomorgroupid && rplyVal && rplyVal.LevelUp) {
		rplyVal.text = displayname ? rplyVal.LevelUp + '\n' + rplyVal.text : rplyVal.LevelUp + '\n' + rplyVal.text;
	}

	//Linecountroll++;
	if (!rplyVal.text) {
		return;
	}
	if (privatemsg) {
		for (const message of privateRollMessages(privatemsg, userid, roomorgroupid, displayname, gms, rplyVal.text, t)) {
			if (message.to === roomorgroupid) replyMessagebyReplyToken(event, message.text);
			else SendToId(message.to, message.text);
		}
		return;
	}
	if (displayname && rplyVal.type !== 'image') {
		displayname = '@' + displayname;
		displayname += candle.checker(userid) ? ' ' + candle.checker(userid) : '';
		displayname += rplyVal.statue ? ' ' + rplyVal.statue + '\n' : '\n';
		rplyVal.text = displayname + rplyVal.text;
	}
	if (roomorgroupid || userid) return replyMessagebyReplyToken(event, rplyVal);
	return;
	} catch (error) {
		console.error('[Line] handleEvent error:', error.message);
		// Don't re-throw the error to prevent it from bubbling up to Promise.all
	}
}

async function __sendMeMessage({ event, rplyVal, roomorgroupid }) {
	if (roomorgroupid) {
		let temp = HandleMessage(rplyVal.myspeck.content);
		const messages = Array.isArray(temp) ? temp : [temp];
		await client.replyMessage({
			replyToken: event.replyToken,
			messages: messages
		}).catch((error) => {
			console.error('[Line] Error:', error.status);
		});
	} else {
		SendToId(event.source.userId, rplyVal.myspeck.content);
	}
	return;
}

let replyMessagebyReplyToken = function (event, Reply) {
	let temp = HandleMessage(Reply);
	const messages = Array.isArray(temp) ? temp : [temp];
	return client.replyMessage({
		replyToken: event.replyToken,
		messages: messages
	}).catch((error) => {
		// Handle reply message errors
		const statusCode = error.status;
		if (statusCode === 404) {
			console.error('[Line] replyMessage 404: Invalid reply token or user blocked bot');
		} else if (statusCode === 400) {
			console.error('[Line] replyMessage 400: Invalid message format');
		} else {
			console.error(`[Line] replyMessage error (${statusCode})`);
		}

		// Fallback for image messages
		if (temp.type === 'image') {
			const tempB = {
				type: 'text',
				text: temp.originalContentUrl
			};
			client.replyMessage({
				replyToken: event.replyToken,
				messages: [tempB]
			}).catch((fallbackError) => {
				console.error(`[Line] replyMessage fallback error (${fallbackError.status})`);
			});
		}
	});
}

function HandleMessage(message) {
	let temp = [];
	switch (true) {
		case message.type == 'text' && message.text != '': {
			for (let i = 0; i < message.text.toString().match(/[\s\S]{1,2000}/g).length; i++) {
				if (i == 0 || i == 1 || i == message.text.toString().match(/[\s\S]{1,2000}/g).length - 2 || i == message.text.toString().match(/[\s\S]{1,2000}/g).length - 1)
					temp.push({
						type: 'text',
						text: message.text.toString().match(/[\s\S]{1,2000}/g)[i]
					})
			}
			return temp;
		}
		case message.type == 'image' && message.text != '': {
			return {
				"type": "image",
				"originalContentUrl": message.text.replace('http://', 'https://'),
				"previewImageUrl": message.text.replace('http://', 'https://')
			};
		}

		case typeof message == 'string': {
			for (let i = 0; i < message.toString().match(/[\s\S]{1,2000}/g).length; i++) {
				if (i == 0 || i == 1 || i == message.toString().match(/[\s\S]{1,2000}/g).length - 2 || i == message.toString().match(/[\s\S]{1,2000}/g).length - 1)
					temp.push({
						type: 'text',
						text: message.toString().match(/[\s\S]{1,2000}/g)[i]
					});
			}
			return temp;
		}
		case message.text != '': {
			for (let i = 0; i < message.text.toString().match(/[\s\S]{1,2000}/g).length; i++) {
				if (i == 0 || i == 1 || i == message.text.toString().match(/[\s\S]{1,2000}/g).length - 2 || i == message.text.toString().match(/[\s\S]{1,2000}/g).length - 1)
					temp.push({
						type: 'text',
						text: message.text.toString().match(/[\s\S]{1,2000}/g)[i]
					})
			}
			return temp;
		}
		default: {
			break;
		}
	}
}
// listen on port
const privateKey = (process.env.KEY_PRIKEY) ? process.env.KEY_PRIKEY : null;
const certificate = (process.env.KEY_CERT) ? process.env.KEY_CERT : null;
const ca = (process.env.KEY_CA) ? process.env.KEY_CA : null;
let options = {};
async function read() {
	if (!privateKey) return;
	try {
		options = {
			key: (fs.readFileSync(privateKey)) ? fs.readFileSync(privateKey) : null,
			cert: (fs.readFileSync(certificate)) ? fs.readFileSync(certificate) : null,
			ca: (fs.readFileSync(ca)) ? fs.readFileSync(ca) : null
		};
	} catch (error) {
		console.error('[error of key]:', error)
	}
}

(async () => {
	await read()
})();
const useSSL = options && options.key;
const server = useSSL ? https.createServer(options, app) : http.createServer(app);
server.listen(port, () => {
	const protocol = useSSL ? 'https' : 'http';
	console.log(`[Line] Line BOT listening on ${protocol}://127.0.0.1:${port}`);
});

// Handle malformed client requests to prevent socket warnings
server.on('clientError', (err, socket) => {
	try {
		if (socket && socket.writable) {
			// Respond with a simple 400 so clients don't retry the same bad request
			socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
		}
	} catch {
		// Intentionally ignore write errors
	} finally {
		try {
			if (socket && !socket.destroyed) socket.destroy(err);
		} catch { /* ignore */ }
	}
});

// Handle TLS-specific errors
server.on('tlsClientError', (err, socket) => {
	try {
		if (socket && !socket.destroyed) socket.destroy(err);
	} catch { /* ignore */ }
});





async function sendNewstoAll(rply) {
	for (let index = 0; index < rply.target.length; index++) {
		SendToId(rply.target[index].userID, rply.sendNews);
	}
}
if (agenda && agenda.agenda && lineAgenda) {
	agenda.agenda.define("scheduleAtMessageLine", async (job) => {
		//指定時間一次	
		let data = job.attrs.data;
		const locale = await i18n.resolveLocale({
			groupid: data.groupid || '',
			userid: data.userid || '',
			botname: 'Line',
		});
		let text = await rollText(data.replyText, {
			botname: 'Line',
			groupid: data.groupid,
			userid: data.userid,
			channelid: data.channelid,
			locale,
		});
		//SendToReply(ctx, text)
		SendToId(
			data.groupid, text
		)
		try {
			await job.remove();
		} catch (error) {
			console.error("[Line] Error removing job from collection:scheduleAtMessageLine", error);
		}
	});

	agenda.agenda.define("scheduleCronMessageLine", async (job) => {
		//指定時間一次	
		let data = job.attrs.data;
		const locale = await i18n.resolveLocale({
			groupid: data.groupid || '',
			userid: data.userid || '',
			botname: 'Line',
		});
		let text = await rollText(data.replyText, {
			botname: 'Line',
			groupid: data.groupid,
			userid: data.userid,
			channelid: data.channelid,
			locale,
		});
		//SendToReply(ctx, text)
		SendToId(
			data.groupid, text
		)
		try {
			if ((new Date(Date.now()) - data.createAt) >= SIX_MONTH) {
				await job.remove();
				SendToId(
					data.groupid, i18n.createTranslator(locale)('platform.schedule.six_month_remove')
				)
			}
		} catch (error) {
			console.error("[Line] Error removing job from collection:scheduleCronMessageLine", error);
		}
	});
}


app.on('UnhandledPromiseRejection', error => {
	// Will print "unhandledRejection err is not defined"
	console.error('[Line] Unhandled promise rejection:', error.message);
});
app.on('unhandledRejection', error => {
	// Will print "unhandledRejection err is not defined"
	console.error('[Line] Unhandled rejection:', error.message);
});
function SendToId(targetid, Reply) {
	const temp = HandleMessage(Reply);
	const messages = Array.isArray(temp) ? temp : [temp];
	client.pushMessage({
		to: targetid,
		messages: messages
	}).catch((error) => {
		const statusCode = error.status;
		if (statusCode === 429) return; // Rate limit, ignore

		if (statusCode === 404) {
			console.error(`[Line] pushMessage 404: User not found or blocked bot (${targetid})`);
		} else if (statusCode === 400) {
			console.error('[Line] pushMessage 400: Invalid message format');
		} else {
			console.error(`[Line] pushMessage error (${statusCode}): ${targetid}`);
		}
	});
}

function privateRollMessages(mode, userid, groupid, displayname, gms, text, t) {
	const noticeKeys = [
		null,
		displayname ? 'dr_self_with_name' : 'dr_self_no_name',
		displayname ? 'ddr_in_progress_self_with_name' : 'ddr_in_progress_self_no_name',
		displayname ? 'dddr_in_progress_with_name' : 'dddr_in_progress_no_name',
	];
	if (!noticeKeys[mode]) throw new Error('Unknown LINE private roll mode');
	const validGms = gms.filter(gm => /^U[\da-f]{32}$/i.test(gm.userid));
	const messages = [];
	if (groupid && (mode !== 1 || userid)) {
		const targets = validGms.map(gm => gm.diyName || '@' + gm.displayname).join(', ');
		messages.push({ to: groupid, text: t('platform.dark_roll.' + noticeKeys[mode], { displayname, targets }) });
	}
	const recipients = new Set(mode > 1 ? validGms.map(gm => gm.userid) : []);
	if (mode !== 3 && /^U[\da-f]{32}$/i.test(userid)) recipients.add(userid);
	const dm = displayname ? t('platform.dark_roll.dm_prefix', { displayname }) + text : text;
	for (const to of recipients) messages.push({ to, text: dm });
	return messages;
}

// LINE may accept a push even when the acknowledgement is lost. Keep the same
// request body and retry key for each recipient until the queue finishes.
async function pushQueuedMessage(progress, { to, text }) {
	let entry = progress.get(to);
	if (!entry) {
		entry = { key: randomUUID(), request: { to, messages: HandleMessage(text) } };
		progress.set(to, entry);
	}
	if (entry.done) return;
	try {
		await client.pushMessage(entry.request, entry.key);
	} catch (error) {
		const accepted = error.status === 409 && error.headers?.get?.('x-line-accepted-request-id');
		if (!accepted) {
			if (![400, 403, 404].includes(error.status)) throw error;
			console.warn(`[Line] queued push rejected for recipient (HTTP ${error.status})`);
		}
	}
	entry.done = true;
}

deferQueue.registerDeliverer('Line', async (job, result) => {
	const { privatemsg, lineGmIds = [], targetId, chatId, userid } = job.replyTarget || {};
	const { groupid, displayname, locale } = job.params || {};
	const body = [result?.LevelUp, result?.text].filter(Boolean).join('\n');
	if (!body) return;
	const progress = result._deferDropped ? new Map() : (job.lineDelivery ||= new Map());
	if (!privatemsg || result._deferDropped) {
		const to = targetId || chatId || groupid || job.userid;
		if (to) await pushQueuedMessage(progress, { to, text: body });
		return;
	}
	const current = privatemsg > 1 ? await darkRolling.getCurrentGroupGms(groupid) : [];
	const gms = current.filter(gm => lineGmIds.includes(gm.userid));
	const messages = privateRollMessages(privatemsg, userid, groupid, displayname, gms, body, i18n.createTranslator(locale));
	const sent = await Promise.allSettled(messages.map(message => pushQueuedMessage(progress, message)));
	const failed = sent.find(attempt => attempt.status === 'rejected');
	if (failed) throw failed.reason;
});
async function nonDice(event) {
	try {
		await courtMessage({ result: "", botname: "Line", inputStr: "" });
		const roomorgroupid = event.source.groupId || event.source.roomId || '';
		const userid = event.source.userId || '';

		// Skip if no room/group ID or no valid user ID
		if (!roomorgroupid || !userid || userid.trim() === '') {
			return null;
		}

		const profile = await getUserProfile(event, userid);
		const displayname = (profile && profile.displayName) ? profile.displayName : '';

		const locale = await i18n.resolveLocale({ groupid: roomorgroupid, userid, botname: 'Line' });
		const LevelUp = await EXPUP(roomorgroupid, userid, displayname, "", null, "", null, locale);
		if (roomorgroupid && LevelUp && LevelUp.text) {
			replyMessagebyReplyToken(event, LevelUp.text);
		}
	} catch (error) {
		console.error('[Line] nonDice processing error:', error.message);
	}
	return null;
}

