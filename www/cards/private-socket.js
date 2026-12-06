'use strict';

const crypto = require('node:crypto');
const schema = require('../../modules/db/schema');
const { resolveCharacterAction } = require('../../modules/www/character-action-router');
const security = require('../../utils/security');
const { safeSocketHandler } = security;
const { limitRaterChatRoom, limitRaterCardRead, limitRaterCard } = require('../limits');
const { getSocketT, i18n } = require('../locale');
const candle = require('../../modules/misc/candleDays');

const salt = process.env.SALT;

// ⚠️ DEPRECATED: Legacy password hashing - insecure!
// This function is kept for backward compatibility with existing password hashes
// New code should use security.hashPassword() and security.verifyPassword()
// eslint-disable-next-line no-unused-vars
function SHA(text) {
    return crypto.createHmac('sha256', text)
        .update(salt)
        .digest('hex');
}

// 🔒 Secure password verification
// Handles both legacy SHA hashes and new bcrypt hashes
async function verifyPasswordSecure(password, hash) {
    try {
        // Use the security module which handles both legacy and new hashes
        return await security.verifyPassword(password, hash);
    } catch (error) {
        console.error('[Web Server] 🔒 Password verification error:', error.message);
        return false;
    }
}

function checkNullItem(target) {
    return target.filter(item => item.name);
}
function validateCardPayload(card, locale = i18n.DEFAULT_LOCALE) {
    const t = i18n.createTranslator(locale);
    try {
        if (!card) return t('character.validation_invalid_input');
        const name = (card.name || '').toString().trim();
        if (!name) return t('character.validation_name_empty');
        if (name.length > 50) return t('character.validation_name_too_long');

        const norm = (s) => (s || '').toString().trim().toLowerCase();
        const tooLong = (v, m) => (v || '').toString().length > m;
        const findDups = (arr) => {
            const seen = new Set();
            const d = new Set();
            for (const it of (arr || [])) {
                const k = norm(it && it.name);
                if (!k) continue;
                if (seen.has(k)) d.add((it.name || '').toString()); else seen.add(k);
            }
            return [...d];
        };

        const sD = findDups(card.state);
        const rD = findDups(card.roll);
        const nD = findDups(card.notes);
        if (sD.length > 0 || rD.length > 0 || nD.length > 0) return t('character.validation_duplicate_names');

        for (const it of (card.state || [])) {
            if (!it || !it.name || !it.name.toString().trim()) return t('character.validation_state_name_empty');
            if (tooLong(it.name, 50)) return t('character.validation_state_name_too_long', { name: it.name });
            if (tooLong(it.itemA, 50)) return t('character.validation_state_value_a_too_long', { name: it.name });
            if (tooLong(it.itemB, 50)) return t('character.validation_state_value_b_too_long', { name: it.name });
        }
        for (const it of (card.roll || [])) {
            if (!it || !it.name || !it.name.toString().trim()) return t('character.validation_roll_name_empty');
            if (tooLong(it.name, 50)) return t('character.validation_roll_name_too_long', { name: it.name });
            if (tooLong(it.itemA, 150)) return t('character.validation_roll_content_too_long', { name: it.name });
        }
        for (const it of (card.notes || [])) {
            if (!it || !it.name || !it.name.toString().trim()) return t('character.validation_notes_name_empty');
            if (tooLong(it.name, 50)) return t('character.validation_notes_name_too_long', { name: it.name });
            if (tooLong(it.itemA, 1500)) return t('character.validation_notes_content_too_long', { name: it.name });
        }
        return null;
    } catch {
        return t('character.validation_failed');
    }
}

function connect(socket, relay) {
    socket.on('getListInfo', safeSocketHandler('getListInfo', async message => {
        const t = getSocketT(socket);
        // Use cardRead limit for list info (less restrictive)
        if (await limitRaterCardRead(socket.handshake.address)) return;

        try {
            // 🔒 驗證輸入
            const validation = security.validateCredentials(message);
            if (!validation.valid) {
                console.warn('[Web Server] 🔒 Invalid credentials format:', validation.error, 'from IP:', socket.handshake.address);
                socket.emit('getListInfo', {
                    temp: null,
                    id: [],
                    error: t('www.socket.invalid_credentials_format'),
                    code: 'INVALID_FORMAT'
                });
                return;
            }

            const { userName, userPassword: password } = validation.data;

            // 🔒 防止 NoSQL 注入 - 強制型別轉換
            let filter = {
                userName: String(userName).trim()
            };

            let doc = await schema.accountPW.findOne(filter)
                .catch(error => {
                    console.error('[Web Server] 🔒 MongoDB error during authentication:', error.message);
                    socket.emit('getListInfo', {
                        temp: null,
                        id: [],
                        error: t('www.socket.db_error'),
                        code: 'DB_ERROR'
                    });
                    return null;
                });

            const emitAuthFailure = () => {
                socket.emit('getListInfo', {
                    temp: null,
                    id: [],
                    error: t('www.socket.login_failed'),
                    code: 'AUTH_FAILED'
                });
            };

            if (!doc) {
                console.warn('[Web Server] 🔒 Login failed (user not found):', userName, 'from IP:', socket.handshake.address);
                emitAuthFailure();
                return;
            }

            const isValid = await verifyPasswordSecure(password, doc.password);
            if (!isValid) {
                console.warn('[Web Server] 🔒 Login failed (invalid password):', userName, 'from IP:', socket.handshake.address);
                emitAuthFailure();
                return;
            }

            // 🔄 自動升級密碼（如果使用舊密碼）
            try {
                const upgraded = await security.upgradePasswordIfLegacy(userName, password, doc.password);
                if (upgraded) {
                    console.log(`[www] 🔄 Password automatically upgraded for user: ${userName}`);
                    // 重新獲取用戶數據（包含升級後的密碼）
                    doc = await schema.accountPW.findOne({ userName: userName });
                }
            } catch (error) {
                console.error('[Web Server] 🔄 Password upgrade failed:', error.message);
                // 升級失敗不影響登入流程
            }

            // 驗證成功，獲取數據
            let temp;
            if (doc.id) {
                temp = await schema.characterCard.find({ id: doc.id })
                    .catch(error => {
                        console.error('[Web Server] 🔒 MongoDB error:', error.message);
                        return null;
                    });
            }

            let id = doc.channel || [];

            // 🔐 生成JWT token
            let jwtToken = null;
            if (security.generateToken) {
                try {
                    jwtToken = security.generateToken({
                        id: doc._id.toString(),
                        userName: userName
                    });
                    console.log(`[www] 🔐 JWT token generated for user: ${userName}`);
                } catch (error) {
                    console.error('[Web Server] 🔐 JWT token generation failed:', error.message);
                }
            }

            socket.emit('getListInfo', { temp, id, token: jwtToken });

        } catch (error) {
            console.error('[Web Server] 🔒 getListInfo error:', error.message);
            socket.emit('getListInfo', { temp: null, id: [] });
        }
    }))

    socket.on('rolling', safeSocketHandler('rolling', async message => {
        if (await limitRaterChatRoom(socket.handshake.address)) return;
        if (!message.item || !message.doc) return;
        const { characterResult: result, rplyVal } = await resolveCharacterAction({
            doc: message.doc,
            item: message.item,
            locale: socket._hktrpgLocale,
            botname: 'WWW',
            replyTarget: {
                botname: 'WWW',
                kind: 'characterAction',
                eventName: 'rolling',
                includeCandle: true,
                userid: socket.id,
                socket,
            },
        });

        // 訊息來到後, 會自動跳到analytics.js進行骰組分析
        // 如希望增加修改骰組,只要修改analytics.js的條件式 和ROLL內的骰組檔案即可,然後在HELP.JS 增加說明.
        if (rplyVal?.deferred) return;
        if (!result && rplyVal?.text) return socket.emit('rolling', rplyVal.text);
        if (rplyVal && rplyVal.text && result) {
            socket.emit('rolling', result.characterReRollName + '：\n' + rplyVal.text + candle.checker())

            // If a selectedGroupId is provided, use it as the target for the roll
            if (message.selectedGroupId && message.selectedGroupId !== "") {
                try {
                    // 🔒 使用JWT Token驗證
                    const validation = security.validateJWTAuth({
                        token: message.token,
                        userName: message.userName
                    });
                    if (!validation.valid) {
                        console.warn('[Web Server] 🔒 Invalid JWT auth for rolling:', validation.error);
                        return;
                    }

                    const { userName } = validation.data;

                    let filter = {
                        userName: String(userName).trim()
                    };

                    let doc = await schema.accountPW.findOne(filter).catch(error => console.error('[Web Server] MongoDB error:', error.name, error.message));

                    if (doc) {
                        // 🔒 JWT token已經驗證了用戶身份，不需要密碼驗證
                        if (doc.channel) {
                            // Find the channel with matching ID - needs to be compared as strings
                            const targetChannel = doc.channel.find(ch => ch._id && ch._id.toString() === message.selectedGroupId);
                            if (targetChannel) {
                                rplyVal.text = '@' + message.cardName + ' - ' + message.item + '\n' + rplyVal.text;
                                if (targetChannel.botname) {
                                    if (!relay.sendTo) return;
                                    relay.sendTo({
                                        target: {
                                            id: targetChannel.id,
                                            botname: targetChannel.botname
                                        },
                                        text: rplyVal.text
                                    });
                                }
                            }
                        }
                    }
                } catch (error) {
                    console.error('[Web Server] Error handling selectedGroupId in rolling event:', error.message);
                }
            }
            // Legacy support for rollTarget
            else if (message.rollTarget && message.rollTarget.id && message.rollTarget.botname && message.userName && message.userPassword && message.cardName) {
                try {
                    // 🔒 驗證憑證
                    const validation = security.validateCredentials(message);
                    if (!validation.valid) {
                        console.warn('[Web Server] 🔒 Invalid credentials for rolling:', validation.error);
                        return;
                    }

                    const { userName, userPassword: password } = validation.data;

                    // 🔒 防止 NoSQL 注入
                    let filter = {
                        userName: String(userName).trim(),
                        "channel.id": String(message.rollTarget.id).trim(),
                        "channel.botname": String(message.rollTarget.botname).trim()
                    };

                    let userDoc = await schema.accountPW.findOne(filter)
                        .catch(error => {
                            console.error('[Web Server] 🔒 MongoDB error:', error.message);
                            return null;
                        });

                    if (!userDoc) {
                        console.warn('[Web Server] 🔒 User not found for rolling');
                        return;
                    }

                    // 🔒 驗證密碼
                    const isValid = await verifyPasswordSecure(password, userDoc.password);
                    if (!isValid) {
                        console.warn('[Web Server] 🔒 Invalid password for rolling');
                        return;
                    }

                    // 🔄 自動升級密碼（如果使用舊密碼）
                    try {
                        const upgraded = await security.upgradePasswordIfLegacy(userName, password, userDoc.password);
                        if (upgraded) {
                            console.log(`[www] 🔄 Password automatically upgraded for rolling user: ${userName}`);
                            // 重新獲取用戶數據（包含升級後的密碼）
                            userDoc = await schema.accountPW.findOne(filter);
                        }
                    } catch (error) {
                        console.error('[Web Server] 🔄 Password upgrade failed for rolling:', error.message);
                        // 升級失敗不影響擲骰流程
                    }

                    let filter2 = {
                        "botname": String(message.rollTarget.botname).trim(),
                        "id": String(message.rollTarget.id).trim()
                    };

                    let allowRollingResult = await schema.allowRolling.findOne(filter2)
                        .catch(error => {
                            console.error('[Web Server] 🔒 MongoDB error:', error.message);
                            return null;
                        });

                    if (!allowRollingResult) {
                        console.warn('[Web Server] 🔒 Rolling not allowed for this target');
                        return;
                    }

                    rplyVal.text = '@' + message.cardName + ' - ' + message.item + '\n' + rplyVal.text;
                    if (message.rollTarget.botname && relay.sendTo) {
                        relay.sendTo({
                            target: message.rollTarget,
                            text: rplyVal.text
                        });
                    }
                } catch (error) {
                    console.error('[Web Server] 🔒 Rolling error:', error.message);
                }
            }
        }
    }))

    socket.on('removeChannel', safeSocketHandler('removeChannel', async message => {
        const t = getSocketT(socket);
        if (await limitRaterCard(socket.handshake.address)) return;
        //回傳 message 給發送訊息的 Client
        try {
            // 🔒 使用JWT Token驗證
            const validation = security.validateJWTAuth({
                token: message.token,
                userName: message.userName
            });
            if (!validation.valid) {
                socket.emit('removeChannel', { success: false, message: t('www.socket.invalid_jwt') });
                return;
            }

            const { userName } = validation.data;

            // 🔒 防止 NoSQL 注入 - 強制型別轉換
            let filter = {
                userName: String(userName).trim()
            };

            let doc = await schema.accountPW.findOne(filter)
                .catch(error => {
                    console.error('[Web Server] 🔒 MongoDB error:', error.message);
                    return null;
                });

            // 🔒 JWT token已經驗證了用戶身份，不需要密碼驗證
            if (!doc) {
                socket.emit('removeChannel', { success: false, message: t('www.socket.user_not_found') });
                return;
            }

            const result = await schema.accountPW.updateOne({
                "userName": userName
            }, {
                $pull: {
                    channel: {
                        "id": message.channelId
                    }
                }
            });

            // Send response back to client
            if (result.modifiedCount > 0) {
                socket.emit('removeChannel', { success: true, message: t('www.socket.channel_removed') });
            } else {
                socket.emit('removeChannel', { success: false, message: t('www.socket.channel_not_found') });
            }
        } catch (error) {
            console.error('core-www removeChannel ERROR:', error);
            socket.emit('removeChannel', { success: false, message: t('www.socket.db_error_detail', { message: error.message }) });
        }

    }))

    socket.on('updateCard', safeSocketHandler('updateCard', async message => {
        if (await limitRaterCard(socket.handshake.address)) return;

        try {
            // 🔒 使用JWT Token驗證
            const validation = security.validateJWTAuth({
                token: message.token,
                userName: message.userName
            });

            if (!validation.valid) {
                console.warn('[Web Server] 🔒 Invalid JWT auth for updateCard:', validation.error);
                socket.emit('updateCard', false);
                return;
            }

            const { userName } = validation.data;

            // 🔒 防止 NoSQL 注入
            let filter = {
                userName: String(userName).trim()
            };

            let doc = await schema.accountPW.findOne(filter)
                .catch(error => {
                    console.error('[Web Server] 🔒 MongoDB error:', error.message);
                    return null;
                });

            // 🔒 JWT token已經驗證了用戶身份，不需要密碼驗證
            if (!doc) {
                console.warn('[Web Server] 🔒 User not found for updateCard:', userName);
                socket.emit('updateCard', false);
                return;
            }

            // 驗證成功，更新卡片
            let temp;
            if (doc.id && message.card) {
                // 後端驗證：禁止同名與超長內容
                const validationError = validateCardPayload(message.card, message.locale);
                if (validationError) {
                    console.warn('updateCard validation failed:', validationError);
                    socket.emit('updateCard', false);
                    return;
                }
                message.card.state = checkNullItem(message.card.state || []);
                message.card.roll = checkNullItem(message.card.roll || []);
                message.card.notes = checkNullItem(message.card.notes || []);

                temp = await schema.characterCard.findOneAndUpdate({
                    id: doc.id,
                    _id: message.card._id
                }, {
                    $set: {
                        public: message.card.public,
                        image: message.card.image,
                        state: message.card.state,
                        roll: message.card.roll,
                        notes: message.card.notes,
                    }
                }).catch(error => {
                    console.error('[Web Server] 🔒 MongoDB error:', error.message);
                    return null;
                });
            }

            socket.emit('updateCard', !!temp);

        } catch (error) {
            console.error('[Web Server] 🔒 updateCard error:', error.message);
            socket.emit('updateCard', false);
        }
    }))
}

module.exports = { connect };
