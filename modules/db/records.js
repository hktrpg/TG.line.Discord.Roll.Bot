/* eslint-disable no-unused-vars */
"use strict";
const {
    EventEmitter
} = require("events");
require('events').EventEmitter.defaultMaxListeners = Infinity;
const NodeCache = require('node-cache');
const { validate } = require('jsonschema');
const schema = require('./schema.js');

// 🔒 Try to load security utilities
let security;
try {
    security = require('../../utils/security.js');
} catch {
    console.warn('[Records] ⚠️ Security utilities not found, using basic validation');
}

// Cache configuration
const CACHE_TTL = 300; // 5 minutes
const cache = new NodeCache({ stdTTL: CACHE_TTL });

// Validation schemas
const validationSchemas = {
    groupUpdate: {
        type: "object",
        required: ["groupid"],
        properties: {
            groupid: { type: "string" },
            blockfunction: { type: "array" },
            randomAnsfunction: { type: "array" },
            trpgDatabasefunction: { type: "array" },
            GroupSettingfunction: { type: "array" },
            trpgCommandfunction: { type: "array" },
            trpgDarkRollingfunction: { type: "array" },
            trpgLevelSystemfunction: { type: "array" }
        }
    }
};

// 🔒 Input Validation Helper
const InputValidator = {
    sanitizeString(input, maxLength = 100) {
        if (typeof input !== 'string') {
            return '';
        }
        return input.trim().slice(0, maxLength);
    },
    
    sanitizeGroupId(groupId) {
        if (typeof groupId !== 'string') {
            throw new TypeError('Invalid groupId type - expected string');
        }
        const sanitized = groupId.trim();
        if (!sanitized || sanitized.length > 100) {
            throw new TypeError('Invalid groupId length');
        }
        return sanitized;
    },
    
    sanitizeObject(obj) {
        if (!obj || typeof obj !== 'object') {
            throw new TypeError('Invalid object type');
        }
        // Prevent prototype pollution (only block if these are OWN keys)
        const hasOwn = Object.prototype.hasOwnProperty;
        if (hasOwn.call(obj, '__proto__') || hasOwn.call(obj, 'constructor') || hasOwn.call(obj, 'prototype')) {
            throw new TypeError('Suspicious object detected');
        }
        return obj;
    },
    
    validateChatMessage(message) {
        // 使用 security.js 的验证，如果可用
        if (security && security.validateChatMessage) {
            return security.validateChatMessage(message);
        }
        
        // Fallback 基本验证
        if (!message || typeof message !== 'object') {
            return { valid: false, error: 'Invalid message format' };
        }
        
        const name = String(message.name || '').trim();
        const msg = String(message.msg || '').trim();
        const roomNumber = String(message.roomNumber || '').trim();
        
        if (!name || name.length > 50) {
            return { valid: false, error: 'Invalid name' };
        }
        
        if (!msg || msg.length > 2000) {
            return { valid: false, error: 'Invalid message' };
        }
        
        if (!roomNumber || roomNumber.length > 50) {
            return { valid: false, error: 'Invalid room number' };
        }
        
        // 检查可疑模式
        const suspiciousPatterns = [
            /<script/i,
            /javascript:/i,
            /on\w+\s*=/i
        ];
        
        for (const pattern of suspiciousPatterns) {
            if (pattern.test(msg)) {
                return { valid: false, error: 'Suspicious content detected' };
            }
        }
        
        return {
            valid: true,
            data: {
                name: name.slice(0, 50),
                msg: msg.slice(0, 2000),
                roomNumber: roomNumber.slice(0, 50)
            }
        };
    }
};

class DatabaseOperation {
    constructor(schema) {
        this.schema = schema;
    }

    async findOneAndUpdate(query, update, options = {}) {
        try {
            const normalizedOptions = { ...options };
            // Mongoose 9: `new` is deprecated in findOneAndUpdate/findOneAndReplace.
            // Keep backward compatibility by translating `new` to `returnDocument`.
            if (Object.prototype.hasOwnProperty.call(normalizedOptions, 'new')) {
                normalizedOptions.returnDocument = normalizedOptions.new ? 'after' : 'before';
                delete normalizedOptions.new;
            } else if (!Object.prototype.hasOwnProperty.call(normalizedOptions, 'returnDocument')) {
                normalizedOptions.returnDocument = 'after';
            }

            const result = await this.schema.findOneAndUpdate(query, update, {
                runValidators: true,
                ...normalizedOptions
            });
            return result;
        } catch (error) {
            console.error(`[Records] Database operation failed:`, error);
            throw error;
        }
    }

    async find(query = {}, options = {}) {
        try {
            const result = await this.schema.find(query, options);
            return result;
        } catch (error) {
            console.error(`[Records] Database find operation failed:`, error);
            throw error;
        }
    }

    async countDocuments(query = {}) {
        try {
            const count = await this.schema.countDocuments(query);
            return count;
        } catch (error) {
            console.error(`[Records] Count documents operation failed:`, error);
            throw error;
        }
    }

    async deleteMany(query) {
        try {
            const result = await this.schema.deleteMany(query);
            return result;
        } catch (error) {
            console.error(`[Records] Delete many operation failed:`, error);
            throw error;
        }
    }
}

class Records extends EventEmitter {
    constructor() {
        super();
        this.maxChatMessages = 100;
        this.ChatRoomModel = schema.chatRoom;
        this.pendingChatRetention = new Set();
        this.chatRetentionRunning = false;
        this.dbOperations = {};

        // Initialize database operations for each schema
        for (const key of Object.keys(schema)) {
            this.dbOperations[key] = new DatabaseOperation(schema[key]);
        }
    }

    async updateRecord(databaseName, query, update, options = {}) {
        try {
            // 🔒 Sanitize groupId if present in query
            if (query && query.groupid) {
                try {
                    query.groupid = InputValidator.sanitizeGroupId(query.groupid);
                } catch (error) {
                    console.error(`[Records] [SECURITY] Invalid groupId:`, error.message);
                    throw error;
                }
            }
            
            // 🔒 Validate query object
            try {
                if (query && typeof query === 'object') {
                    InputValidator.sanitizeObject(query);
                }
            } catch (error) {
                console.error(`[Records] [SECURITY] Suspicious query object:`, error.message);
                throw error;
            }
            
            // Validate input data if schema exists
            if (validationSchemas[databaseName]) {
                const validationResult = validate(query, validationSchemas[databaseName]);
                if (!validationResult.valid) {
                    throw new Error(`Validation failed: ${validationResult.errors.join(', ')}`);
                }
            }

            // Always perform database operation
            const document = await this.dbOperations[databaseName].findOneAndUpdate(query, update, options);

            // Update cache with new document
            if (document) {
                const cacheKey = `${databaseName}:${JSON.stringify(query)}`;
                cache.set(cacheKey, document);
            }

            return document;
        } catch (error) {
            console.error(`[Records] Database operation failed for ${databaseName}:`, error);
            throw error;
        }
    }

    // Group block function operations
    async setBlockFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { blockfunction: data.blockfunction } }, { upsert: true });
    }

    async pushBlockFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $push: { blockfunction: data.blockfunction } }, { returnDocument: 'after', upsert: true });
    }

    // Random answer operations
    async pushRandomAnswerFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $push: { randomAnsfunction: data.randomAnsfunction } }, { returnDocument: 'after', upsert: true });
    }

    async setRandomAnswerFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { randomAnsfunction: data.randomAnsfunction } }, { upsert: true });
    }

    async pushRandomAnswerAllGroup(databaseName, data) {
        return await this.updateRecord(databaseName, {}, { $push: { randomAnsAllgroup: data.randomAnsAllgroup } }, { returnDocument: 'after', upsert: true });
    }

    async setRandomAnswerAllGroup(databaseName, data) {
        return await this.updateRecord(databaseName, {}, { $set: { randomAnsAllgroup: data.randomAnsAllgroup } }, { upsert: true });
    }

    // Generic get operation
    async get(target) {
        try {
            // Check database connection before attempting operation
            const dbConnector = require('./connector.js');
            const mongoose = dbConnector.mongoose;

            // Check connection status more reliably using multiple sources (compatible with Mongoose 9)
            let isConnectionReady = false;
            try {
                // First check: Use checkHealth from db-connector
                const health = dbConnector.checkHealth();
                // Connection is ready if: readyState is 1 (connected) or 2 (connecting), and isConnected flag is true
                // State 2 (connecting) is acceptable as operations can be buffered
                isConnectionReady = health.isConnected && (mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2);
            } catch {
                // Fallback: Check readyState directly (1 = connected, 2 = connecting)
                isConnectionReady = mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2;
            }

            // If not ready, try to wait for connection to be established
            if (!isConnectionReady) {
                // If connection is disconnected (state 0), try to initiate connection
                if (mongoose.connection.readyState === 0) {
                    try {
                        // Attempt to connect (this will wait for existing connection attempt if one exists)
                        await dbConnector.connect();
                        // Re-check connection status after connect attempt
                        const health = dbConnector.checkHealth();
                        isConnectionReady = health.isConnected && (mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2);
                    } catch (error) {
                        // Connection attempt failed, will check again below
                        console.warn(`[Records] Connection attempt failed for ${target}:`, error.message);
                    }
                }

                // If still not ready, wait with timeout
                if (!isConnectionReady) {
                    const maxWaitTime = 10_000; // 10 seconds
                    const startTime = Date.now();
                    
                    // Wait for connection with timeout
                    while (!isConnectionReady && (Date.now() - startTime) < maxWaitTime) {
                        await new Promise(resolve => setTimeout(resolve, 200));
                        
                        // Re-check connection status
                        try {
                            const health = dbConnector.checkHealth();
                            isConnectionReady = health.isConnected && (mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2);
                        } catch {
                            isConnectionReady = mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2;
                        }
                    }
                }

                // If still not connected after waiting, return empty array
                if (!isConnectionReady) {
                    // Only log warning if connection is actually disconnected (state 0, 3, or 4)
                    const readyState = mongoose.connection.readyState;
                    if (readyState === 0 || readyState === 3 || readyState === 4) {
                        console.warn(`[Records] MongoDB connection not ready for ${target} (state: ${readyState}), returning empty array`);
                    }
                    return [];
                }
            }

            if (schema[target]) {
                const documents = await schema[target].find({});
                return documents;
            } else {
                return [];
            }
        } catch (error) {
            console.error(`[Records] Failed to get documents from ${target}:`, error);
            return [];
        }
    }

    // TRPG database operations
    async pushTrpgDatabaseFunction(databaseName, data) {
        try {
            const query = { groupid: data.groupid };
            const update = { $push: { trpgDatabasefunction: data.trpgDatabasefunction[0] } };
            const options = { returnDocument: 'after', upsert: true };

            return await this.updateRecord(databaseName, query, update, options);
        } catch (error) {
            console.error(`[Records] Failed to push trpgDatabaseFunction:`, error);
            throw error;
        }
    }

    async setTrpgDatabaseFunction(databaseName, data) {
        try {
            const query = { groupid: data.groupid };
            const update = { $set: { trpgDatabasefunction: data.trpgDatabasefunction } };
            const options = { returnDocument: 'after', upsert: true };

            return await this.updateRecord(databaseName, query, update, options);
        } catch (error) {
            console.error(`[Records] Failed to set trpgDatabaseFunction:`, error);
            throw error;
        }
    }

    async pushTrpgDatabaseAllGroup(databaseName, data) {
        try {
            const query = {};
            const update = { $push: { trpgDatabaseAllgroup: data.trpgDatabaseAllgroup[0] } };
            const options = { returnDocument: 'after', upsert: true };

            return await this.updateRecord(databaseName, query, update, options);
        } catch (error) {
            console.error(`[Records] Failed to push trpgDatabaseAllGroup:`, error);
            throw error;
        }
    }

    async setTrpgDatabaseAllGroup(databaseName, data) {
        try {
            const query = data._id ? { _id: data._id } : {};
            const update = { $set: { trpgDatabaseAllgroup: data.trpgDatabaseAllgroup } };
            const options = { returnDocument: 'after', upsert: !data._id };

            return await this.updateRecord(databaseName, query, update, options);
        } catch (error) {
            console.error(`[Records] Failed to set trpgDatabaseAllGroup:`, error);
            throw error;
        }
    }

    // Group settings operations
    async pushGroupSettingFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $push: { GroupSettingfunction: data.GroupSettingfunction } }, { returnDocument: 'after', upsert: true });
    }

    async setGroupSettingFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { GroupSettingfunction: data.GroupSettingfunction } }, { upsert: true });
    }

    // TRPG command operations
    async pushTrpgCommandFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $push: { trpgCommandfunction: data.trpgCommandfunction } }, { returnDocument: 'after', upsert: true });
    }

    async setTrpgCommandFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { trpgCommandfunction: data.trpgCommandfunction } }, { upsert: true });
    }

    async editsetTrpgCommandFunction(databaseName, data) {
        const topicRegex = new RegExp(`^${data.trpgCommandfunction[0]?.topic}$`, 'i');
        return await this.updateRecord(databaseName, { groupid: data.groupid, "trpgCommandfunction.topic": topicRegex }, { $set: { "trpgCommandfunction.$.contact": data.trpgCommandfunction[0].contact } }, { returnDocument: 'after', upsert: false });
    }

    // TRPG dark rolling operations
    async pushTrpgDarkRollingFunction(databaseName, data) {
        const entry = Array.isArray(data.trpgDarkRollingfunction)
            ? data.trpgDarkRollingfunction[0]
            : data.trpgDarkRollingfunction;
        return await this.updateRecord(
            databaseName,
            { groupid: data.groupid },
            { $push: { trpgDarkRollingfunction: entry } },
            { returnDocument: 'after', upsert: true }
        );
    }

    async setTrpgDarkRollingFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { trpgDarkRollingfunction: data.trpgDarkRollingfunction } }, { upsert: true });
    }

    // TRPG level system operations
    async pushTrpgLevelSystemFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $push: { trpgLevelSystemfunction: data.trpgLevelSystemfunction } }, { returnDocument: 'after', upsert: true });
    }

    async setTrpgLevelSystemFunctionLevelUpWord(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { LevelUpWord: data.LevelUpWord } }, { upsert: true, setDefaultsOnInsert: true });
    }

    async setTrpgLevelSystemFunctionRankWord(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { RankWord: data.RankWord } }, { upsert: true, setDefaultsOnInsert: true });
    }

    async setTrpgLevelSystemFunctionConfig(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { Switch: data.Switch, Hidden: data.Hidden } }, { upsert: true, setDefaultsOnInsert: true });
    }

    async setTrpgLevelSystemFunctionNewUser(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $push: { trpgLevelSystemfunction: data.trpgLevelSystemfunction } }, { upsert: true });
    }

    async setTrpgLevelSystemFunctionTitleWord(databaseName, data) {
        return await this.updateRecord(databaseName, { groupid: data.groupid }, { $set: { Title: data.Title } }, { upsert: true, setDefaultsOnInsert: true });
    }

    async setTrpgLevelSystemFunctionExpUp(databaseName, groupData, levelData) {
        return await this.updateRecord(databaseName, { groupid: groupData.groupid }, { $set: { trpgLevelSystemfunction: levelData } }, {});
    }

    async maxTrpgLevelSystemFunctionExpUp(databaseName, userId, exp, level, groupData, levelData) {
        return await this.updateRecord(databaseName, { groupid: groupData.groupid, 'trpgLevelSystemfunction.userid': userId }, { $max: { 'trpgLevelSystemfunction.$.EXP': exp, 'trpgLevelSystemfunction.$.Level': level } }, {});
    }

    // Logging operations
    async setTrpgSaveLogFunctionRealTime(databaseName, data) {
        return await this.updateRecord(databaseName, {}, {
            $setOnInsert: { "RealTimeRollingLogfunction.StartTime": data.StartTime },
            $set: { "RealTimeRollingLogfunction.LogTime": data.LogTime, "RealTimeRollingLogfunction.LastTimeLog": data.LastTimeLog },
            $max: {
                "RealTimeRollingLogfunction.DiscordCountRoll": data.DiscordCountRoll,
                "RealTimeRollingLogfunction.DiscordCountText": data.DiscordCountText,
                "RealTimeRollingLogfunction.LineCountRoll": data.LineCountRoll,
                "RealTimeRollingLogfunction.LineCountText": data.LineCountText,
                "RealTimeRollingLogfunction.TelegramCountRoll": data.TelegramCountRoll,
                "RealTimeRollingLogfunction.TelegramCountText": data.TelegramCountText,
                "RealTimeRollingLogfunction.WhatsappCountRoll": data.WhatsappCountRoll,
                "RealTimeRollingLogfunction.WhatsappCountText": data.WhatsappCountText,
                "RealTimeRollingLogfunction.WWWCountRoll": data.WWWCountRoll,
                "RealTimeRollingLogfunction.WWWCountText": data.WWWCountText
            }
        }, { upsert: true, setDefaultsOnInsert: true });
    }

    async maxTrpgSaveLogFunction(databaseName, data) {
        return await this.updateRecord(databaseName, { "RollingLogfunction.LogTime": { '$gte': data.start, '$lte': data.end } }, {
            $set: { "RollingLogfunction.LogTime": data.LogTime },
            $max: {
                "RollingLogfunction.DiscordCountRoll": data.DiscordCountRoll,
                "RollingLogfunction.DiscordCountText": data.DiscordCountText,
                "RollingLogfunction.LineCountRoll": data.LineCountRoll,
                "RollingLogfunction.LineCountText": data.LineCountText,
                "RollingLogfunction.TelegramCountRoll": data.TelegramCountRoll,
                "RollingLogfunction.TelegramCountText": data.TelegramCountText,
                "RollingLogfunction.WhatsappCountRoll": data.WhatsappCountRoll,
                "RollingLogfunction.WhatsappCountText": data.WhatsappCountText,
                "RollingLogfunction.WWWCountRoll": data.WWWCountRoll,
                "RollingLogfunction.WWWCountText": data.WWWCountText
            }
        }, { upsert: true });
    }

    // Chat room operations
    async chatRoomPush(message) {
        try {
            // 🔒 使用增强的输入验证
            const validation = InputValidator.validateChatMessage(message);
            if (!validation.valid) {
                console.error(`[Records] [SECURITY] Invalid chat message: ${validation.error}`);
                throw new Error(`Invalid chat message: ${validation.error}`);
            }

            const { name, msg, roomNumber } = validation.data;
            const safeTime = message.time ? new Date(message.time) : new Date();

            const chatMessage = new this.ChatRoomModel({
                name: name,
                msg: msg,
                time: Number.isNaN(safeTime.getTime()) ? new Date() : safeTime,
                roomNumber: roomNumber
            });
            await chatMessage.save();
            
            // Emit with validated data (locale is request-only, not persisted)
            const savedMessage = {
                _id: chatMessage._id?.toString(),
                name: name,
                msg: msg,
                time: safeTime,
                roomNumber: roomNumber,
                locale: message.locale || undefined
            };
            this.emit("new_message", savedMessage);

            // Clear cache for this room
            cache.del(`chatRoom:${roomNumber}`);

            void this.queueChatRoomRetention(roomNumber);
            return savedMessage;
        } catch (error) {
            console.error('[Records] Chat room push failed:', error.message);
            throw error;
        }
    }

    async queueChatRoomRetention(roomNumber) {
        this.pendingChatRetention.add(roomNumber);
        if (this.chatRetentionRunning) return;

        this.chatRetentionRunning = true;
        try {
            // Serialize cleanup and combine pending writes in the same room.
            for (const room of this.pendingChatRetention) {
                this.pendingChatRetention.delete(room);
                try {
                    await this.pruneChatRoom(room);
                } catch (error) {
                    console.error('[Records] Chat room retention failed:', error?.message);
                }
            }
        } finally {
            this.chatRetentionRunning = false;
        }
    }

    async pruneChatRoom(roomNumber) {
        const messageCount = await this.ChatRoomModel.countDocuments({ roomNumber });
        if (messageCount <= this.maxChatMessages) return;

        // Select overflow from the current newest-first order. Another cleaner
        // may already have removed some of the rows counted above.
        const overflow = await this.ChatRoomModel.find({ roomNumber }, { _id: 1 })
            .sort({ time: -1, _id: -1 }).skip(this.maxChatMessages).lean();
        if (overflow.length > 0) {
            await this.ChatRoomModel.deleteMany({ roomNumber, _id: { $in: overflow.map(row => row._id) } });
            cache.del(`chatRoom:${roomNumber}`);
        }
    }

    async chatRoomGet(roomNumber) {
        try {
            // Reject non-strings so a Socket payload cannot become a Mongo operator.
            if (typeof roomNumber !== 'string') return [];
            const room = roomNumber.trim();
            if (!room || room.length > 50) return [];

            // Check cache first
            const cacheKey = `chatRoom:${room}`;
            const cachedMessages = cache.get(cacheKey);
            if (cachedMessages) {
                return cachedMessages;
            }

            // Always return messages in chronological order with a deterministic tiebreaker
            const messages = await this.ChatRoomModel
                .find({ roomNumber: room })
                .sort({ time: 1, _id: 1 });

            // Update cache
            cache.set(cacheKey, messages);

            return messages;
        } catch (error) {
            console.error('[Records] Chat room get failed:', error);
            throw error;
        }
    }

    chatRoomSetMax(max) {
        this.maxChatMessages = max;
    }

    chatRoomGetMax() {
        return this.maxChatMessages;
    }

    // Forwarded message operations
    async findForwardedMessage(query, options = {}) {
        try {
            // Generate cache key based on both query and options
            const cacheKey = `forwardedMessage:${JSON.stringify(query)}:${JSON.stringify(options)}`;

            // Check cache first
            const cachedMessage = cache.get(cacheKey);
            if (cachedMessage) {
                return cachedMessage;
            }

            // If not in cache, query the database
            let dbQuery = this.dbOperations.forwardedMessage.schema.findOne(query);

            // Apply sort if provided
            if (options.sort) {
                dbQuery = dbQuery.sort(options.sort);
            }

            const message = await dbQuery;

            // Update cache if message found
            if (message) {
                // Update the main cache key
                cache.set(cacheKey, message);

                // Also update individual lookup caches for consistency
                if (message.sourceMessageId) {
                    cache.set(`forwardedMessage:${JSON.stringify({ sourceMessageId: message.sourceMessageId })}`, message);
                }

                if (message.userId) {
                    cache.set(`forwardedMessage:${JSON.stringify({ userId: message.userId })}`, message);
                }

                if (message.userId && message.sourceMessageId) {
                    cache.set(`forwardedMessage:${JSON.stringify({
                        userId: message.userId,
                        sourceMessageId: message.sourceMessageId
                    })}`, message);
                }
            }

            return message;
        } catch (error) {
            console.error(`[Records] Failed to find forwarded message:`, error);
            return null;
        }
    }

    async createForwardedMessage(data) {
        try {
            //console.log(`[DEBUG] Attempting to create forwarded message with data:`, JSON.stringify(data));

            // Check if a message with this fixedId already exists for this user
            const existingMessage = await this.dbOperations.forwardedMessage.schema.findOne({
                userId: data.userId,
                fixedId: data.fixedId
            });

            if (existingMessage) {
                console.error(`[Records] Duplicate fixedId detected for user ${data.userId}: ${data.fixedId}`);
                console.error(`[ERROR] Existing message:`, JSON.stringify(existingMessage));

                // Get a new fixedId for this user
                data.fixedId = await this.getNextFixedIdForUser(data.userId);
                //console.log(`[DEBUG] Adjusted fixedId to: ${data.fixedId}`);
            }

            const message = await this.dbOperations.forwardedMessage.schema.create(data);

            // Update cache with new message
            if (message) {
                // Clear any existing caches for this user to ensure consistency
                this.clearUserForwardedMessageCache(message.userId);

                // Cache for direct sourceMessageId lookup
                cache.set(`forwardedMessage:${JSON.stringify({ sourceMessageId: message.sourceMessageId })}`, message);

                // Cache for userId lookup
                cache.set(`forwardedMessage:${JSON.stringify({ userId: message.userId })}`, message);

                // Cache for combined lookup
                cache.set(`forwardedMessage:${JSON.stringify({
                    userId: message.userId,
                    sourceMessageId: message.sourceMessageId
                })}`, message);

                // Cache for the specific query that would find this message
                cache.set(`forwardedMessage:${JSON.stringify({
                    userId: message.userId,
                    fixedId: message.fixedId
                })}`, message);

                //console.log(`[DEBUG] Successfully created forwarded message with fixedId: ${message.fixedId}`);
            }

            return message;
        } catch (error) {
            console.error(`[ERROR] Failed to create forwarded message:`, error);
            console.error(`[ERROR] Error details:`, JSON.stringify({
                code: error.code,
                keyPattern: error.keyPattern,
                keyValue: error.keyValue
            }));

            // If it's a duplicate key error, try again with a new fixedId
            if (error.code === 11_000 && error.keyPattern && error.keyPattern.fixedId) {
                //console.log(`[DEBUG] Retrying with a new fixedId for user ${data.userId}`);
                data.fixedId = await this.getNextFixedIdForUser(data.userId);
                return this.createForwardedMessage(data);
            }

            throw error;
        }
    }

    async deleteForwardedMessage(filter) {
        try {
            // First find the message to get the sourceMessageId
            const message = await this.dbOperations.forwardedMessage.schema.findOne(filter);
            if (!message) {
                return null;
            }

            // Delete the message
            const deletedMessage = await this.dbOperations.forwardedMessage.schema.findOneAndDelete(filter);

            // Clear all related caches
            if (deletedMessage) {
                // Clear all caches for this user to ensure consistency
                this.clearUserForwardedMessageCache(deletedMessage.userId);

                // Clear the cache for direct sourceMessageId lookup
                cache.del(`forwardedMessage:${JSON.stringify({ sourceMessageId: deletedMessage.sourceMessageId })}`);

                // Clear the cache for userId lookup
                cache.del(`forwardedMessage:${JSON.stringify({ userId: deletedMessage.userId })}`);

                // Clear the cache for combined lookup
                cache.del(`forwardedMessage:${JSON.stringify({
                    userId: deletedMessage.userId,
                    sourceMessageId: deletedMessage.sourceMessageId
                })}`);

                // Clear the cache for the specific query that would find this message
                cache.del(`forwardedMessage:${JSON.stringify({
                    userId: deletedMessage.userId,
                    fixedId: deletedMessage.fixedId
                })}`);

                // Clear any cache with sort options
                cache.del(`forwardedMessage:${JSON.stringify({ userId: deletedMessage.userId })}:${JSON.stringify({ sort: { fixedId: -1 } })}`);
            }

            return deletedMessage;
        } catch (error) {
            console.error(`[ERROR] Failed to delete forwarded message:`, error);
            throw error;
        }
    }

    async findForwardedMessages(filter) {
        try {
            const messages = await this.dbOperations.forwardedMessage.schema.find(filter).sort({ fixedId: 1 });

            // Update cache for each message
            for (const message of messages) {
                // Update the main cache key for this query
                const queryCacheKey = `forwardedMessage:${JSON.stringify(filter)}:${JSON.stringify({ sort: { fixedId: 1 } })}`;
                cache.set(queryCacheKey, messages);

                // Update individual message caches
                if (message.sourceMessageId) {
                    cache.set(`forwardedMessage:${JSON.stringify({ sourceMessageId: message.sourceMessageId })}`, message);
                }

                if (message.userId) {
                    cache.set(`forwardedMessage:${JSON.stringify({ userId: message.userId })}`, message);
                }

                if (message.userId && message.sourceMessageId) {
                    cache.set(`forwardedMessage:${JSON.stringify({
                        userId: message.userId,
                        sourceMessageId: message.sourceMessageId
                    })}`, message);
                }

                // Cache for the specific query that would find this message
                cache.set(`forwardedMessage:${JSON.stringify({
                    userId: message.userId,
                    fixedId: message.fixedId
                })}`, message);
            }

            return messages;
        } catch (error) {
            console.error(`[ERROR] Failed to find forwarded messages:`, error);
            return [];
        }
    }

    // Helper method to clear all caches related to a user's forwarded messages
    clearUserForwardedMessageCache(userId) {
        try {
            // Get all cache keys
            const keys = cache.keys();

            // Filter keys related to this user
            const userKeys = keys.filter(key => {
                try {
                    const keyData = JSON.parse(key.replace('forwardedMessage:', ''));
                    return keyData.userId === userId;
                } catch {
                    return false;
                }
            });

            // Delete all related keys
            for (const key of userKeys) {
                cache.del(key);
            }
        } catch (error) {
            console.error(`[ERROR] Failed to clear user forwarded message cache:`, error);
        }
    }

    async getNextFixedId() {
        try {
            // Find all existing fixedIds
            const messages = await this.dbOperations.forwardedMessage.schema.find({}, { fixedId: 1 })
                .sort({ fixedId: 1 });

            // If no messages exist, start with 1
            if (!messages || messages.length === 0) {
                return 1;
            }

            // Extract all fixedIds into an array
            const existingIds = new Set(messages.map(msg => msg.fixedId));

            // Find the first missing ID starting from 1
            let nextId = 1;
            while (existingIds.has(nextId)) {
                nextId++;
            }

            return nextId;
        } catch (error) {
            console.error(`[ERROR] Failed to get next fixedId:`, error);
            // Return a timestamp-based ID as a fallback
            return Date.now();
        }
    }

    async getNextFixedIdForUser(userId) {
        try {
            // Find all existing fixedIds for this user
            const messages = await this.dbOperations.forwardedMessage.schema.find(
                { userId: userId },
                { fixedId: 1 }
            ).sort({ fixedId: 1 });

            // If no messages exist for this user, start with 1
            if (!messages || messages.length === 0) {
                return 1;
            }

            // Extract all fixedIds into an array
            const existingIds = new Set(messages.map(msg => msg.fixedId));

            // Find the first missing ID starting from 1
            let nextId = 1;
            while (existingIds.has(nextId)) {
                nextId++;
            }
            return nextId;
        } catch (error) {
            console.error(`[ERROR] Failed to get next fixedId for user ${userId}:`, error);
            // Return a timestamp-based ID as a fallback
            return Date.now();
        }
    }

    async countForwardedMessages(filter) {
        try {
            return await this.dbOperations.forwardedMessage.schema.countDocuments(filter);
        } catch (error) {
            console.error(`[ERROR] Failed to count forwarded messages:`, error);
            return 0;
        }
    }

    /**
     * Ensure the unique (userId, fixedId) index exists.
     * Never dropIndexes() — that is a DoS vector if called from user commands.
     */
    async recreateForwardedMessageIndex() {
        try {
            await this.dbOperations.forwardedMessage.schema.collection.createIndex(
                { userId: 1, fixedId: 1 },
                { unique: true }
            );
            return true;
        } catch (error) {
            console.error(`[ERROR] Failed to ensure forwardedMessage index:`, error);
            return false;
        }
    }
}

let instance;

module.exports = (function () {
    if (!instance) {
        instance = new Records();
    }
    return instance;
})();
