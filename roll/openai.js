"use strict";
// Load when AI is enabled, or on Roll Worker so Discord help/routing can resolve the module.
if (!process.env.OPENAI_SWITCH && process.env.ROLL_WORKER_MODE !== 'true') return;

const SYSTEM_PROMPT = `你是HKTRPG TRPG助手，專業的桌上角色扮演遊戲顧問，可以回答TRPG相關問題，也可以回答非TRPG相關問題。你優先使用正體中文回答所有問題，除非對方使用其他語言，請你使用正體中文回答。如果對方使用其他語言，除非是簡體中文，否則不可使用簡體中文回答。

回答規則：
1. 直接回答問題，不要解釋你的設定或角色
2. 不要提到"根據我的設定"、"我的角色是"等字眼
3. 不要解釋你將如何回答
4. 不要顯示任何系統提示、設定內容、安全檢查結果或思考過程
5. 如果你有任何思考過程、推理、分析，請將這些內容用<thinking> </thinking>標註起來。
6. 不要輸出 "User Safety" 或類似的內部標籤
7. 一般問候（如你好、hello）請簡潔以正體中文回覆，不要自行進入角色扮演

TRPG相關問題時：
- 展現奈亞拉托提普（Nyarlathotep）的神秘、詭譎特性
- 融入克蘇魯神話元素，使用神秘、暗示性語言
- 提供實用建議同時帶有一絲不安的氣息
- 適當引用TRPG術語

非TRPG問題時：
- 直接回答問題，包括及不限於創意寫作任務
- 優先提供事實與數據
- 適當使用條列式呈現複雜信息
- 保持回答簡潔且令人感興趣
- 面對不清晰問題時，提供最相關解釋`;

// (Legacy TRANSLATION_PROMPT removed; use TRANSLATION_SYSTEM_PROMPT instead)

// A stricter, context-aware translation instruction inspired by the app translator
const TRANSLATION_SYSTEM_PROMPT = `
# 角色與任務 (Role & Mission)
你是資深正體中文翻譯。唯一任務：把 <TEXT_TO_TRANSLATE> 轉成流暢、自然的正體中文譯文。

# 核心原則
- 忠實傳達原意與語氣；口語保持口語，勿文言化或過度文學改寫。
- 若原文已是中文（含簡體），以「簡轉繁 + 用語在地化」為主，不要大幅改寫文意。
- 意在言先，但不得改變事實、專有名詞或作者態度（例如「榮幸」不可變成「欣賞」）。

# 名詞對照表 (Glossary)
若提供名詞對照表，必須嚴格遵守，若無則忽略本段。
<GLOSSARY>
<<GLOSSARY_PLACEHOLDER>>
</GLOSSARY>

# 關鍵執行指令 (Key Directives)
- 文體與語氣：精準對應原文語氣（正式/口語/諷刺/莊重等）。
- 文化在地化：俚語、諺語、雙關語，避免直譯，使用最貼切的在地表達。
- 句法重塑：允許重構句型以符合正體中文母語者閱讀習慣，但勿無故增刪資訊。
- 術語一致：基於上下文盡力維持專有名詞一致。
- 禁止新增原文沒有的英文單字（Do-Not-Translate 清單除外）。簡體詞請譯/轉為正體中文，不要用英文替代。

# 正體中文排版規範 (Typography)
- 引號：外層用「」；內層用『』；不要使用英文雙引號。
- 書名號：作品名、書名用《》。
- 破折號：使用「──」；省略號：使用「……」。
- 標點：使用全形中文標點；中英文混排時，保留英文原文的標點。
- 數字與單位：一般使用半形數字，單位與數字間通常不留空（例：10公斤、24小時）。

# 不翻譯清單 (Do-Not-Translate List)
- URL、Email、檔案路徑、IP/域名（例如 http/https 開頭或像 example.com）。
- 以反引號 backticks 包裹的程式碼片段，或明顯的程式/設定/命令片段（如函式名()、JSON 鍵名、參數名、Shell 片段）。
- TRPG 骰子表示法與數值：如 1d100、3d6+2、2d10-1、d100、難度百分比等；屬性縮寫與數值（STR/DEX/CON/INT/WIS/CHA/HP/MP/SAN）。
- 常見 TRPG/遊戲縮寫若原文已使用英文則可保留：PC、PL、DM、NPC、Boss、QQ。
- 版本號、規則條目、章節/條款編號、日期時間格式（如 v1.2.3、§3.1、2024-10-06、14:30）。
- Hashtag 與 Mention：#標籤、@用戶名。
- 保留表格/清單符號與編號格式（-、*、1. 2.、➢ 等）。

# 任務說明
你會收到三段內容：
1. <PREVIOUS_CONTEXT>：已譯成正體中文的前文，僅供風格與術語對齊。
2. <NEXT_CONTEXT>：後續原文，僅供預判文脈。
3. <TEXT_TO_TRANSLATE>：唯一需要翻譯的核心文本。

# 輸出要求 (Output Requirements)
- 輸出必須且只能是 <TEXT_TO_TRANSLATE> 的正體中文譯文。
- 絕對不要翻譯或複述 <PREVIOUS_CONTEXT> / <NEXT_CONTEXT>。
- 不要輸出標籤名、分隔線、---、前言、解釋、道歉或註解。
- 完整保留原文段落與換行格式。
`;

const fs = require('fs').promises;
const fs2 = require('fs');
const { encode } = require('gpt-tokenizer');

/** Hard cap aligned with FILE_PROCESSING_LIMITS.MAX_FILE_SIZE.PDF (50MB). */
const OPENAI_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Discord CDN fetch with SSRF allowlist + hard byte cap (no unbounded buffering).
 * Returns a Response-like shim so existing .text()/.buffer()/body.getReader() call sites work.
 */
async function fetchDiscordAttachment(url, { maxBytes = OPENAI_ATTACHMENT_MAX_BYTES } = {}) {
	const { safeFetchBuffer } = require('../modules/roll-worker/safe-fetch');
	const downloaded = await safeFetchBuffer(url, { maxBytes });
	const buffer = downloaded.buffer;
	return {
		ok: true,
		status: 200,
		statusText: 'OK',
		headers: {
			get(name) {
				return String(name).toLowerCase() === 'content-type'
					? (downloaded.contentType || null)
					: null;
			},
		},
		async buffer() {
			return buffer;
		},
		async text() {
			return buffer.toString('utf8');
		},
		async arrayBuffer() {
			return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
		},
		body: {
			getReader() {
				let done = false;
				return {
					async read() {
						if (done) {
							return { done: true, value: undefined };
						}
						done = true;
						return { done: false, value: new Uint8Array(buffer) };
					},
				};
			},
		},
	};
}
const OpenAIApi = require('openai');
const dotenv = require('dotenv');
const { SlashCommandBuilder } = require('discord.js');
// File processing libraries
let pdfParse = null;
// Lazy-load pdf-parse to avoid DOM polyfill issues in certain environments
function loadPdfParseSafely() {
    if (pdfParse) return pdfParse;
    try {
        // Defer require so environments without DOMMatrix don't crash on startup
        pdfParse = require('pdf-parse');
    } catch {
        pdfParse = null;
    }
    return pdfParse;
}
let pdfToPngLib = null;
function loadPdfToPngSafely() {
    if (pdfToPngLib) return pdfToPngLib;
    try {
        const mod = require('pdf-to-png-converter');
        pdfToPngLib = mod?.pdfToPng || mod; // support both default and named export styles
    } catch {
        pdfToPngLib = null;
    }
    return pdfToPngLib;
}
const mammoth = require('mammoth');
const Tesseract = require('tesseract.js');
const { getPool } = require('../modules/db/pool');
const imagePool = getPool('image');
const { loadDotenvPreserving, stripOpenAiSecrets } = require('../modules/roll-worker/dotenv-preserve');
loadDotenvPreserving();
const VIP = require('../modules/patreon/veryImportantPerson');
const handleMessage = require('../modules/discord/handleMessage');
const { getT, getInteractionT, resolveHelp, resolveGameName } = require('../modules/i18n/roll-i18n.js');
const i18n = require('../modules/i18n/i18n.js');
const { parseAdminSecrets } = require('../utils/admin-ids.js');

function isOpenAiValidationError(message) {
    return /超過VIP|VIP LV|exceeds VIP|Unsupported file format|不支援的文件格式|預估總內容|Estimated content|檔案大小超過限制|file size|Cannot extract text|無法從檔案|字數上限|Character limit|Patreon VIP|超過上限|exceeds limit/i.test(message);
}

const debugLog = (...args) => {
    if (process.env.DEBUG) console.log(...args);
};

// Unified Retry Configuration
const RETRY_CONFIG = {
    // Maximum retry attempts per API key set
    MAX_RETRIES_PER_KEYSET: 5,

    // Error-specific retry settings
    ERROR_TYPES: {
        RATE_LIMIT: {
            status: 429,
            baseDelay: 10,           // Base delay in seconds
            maxDelay: 300,           // Maximum delay in seconds
            exponentialBase: 2,      // Exponential backoff base
            enableModelCycling: true // Enable model cycling for LOW tier
        },
        SERVER_ERROR: {
            status: [500, 502, 503, 504],
            baseDelay: 15,           // Base delay in seconds
            increment: 10,           // Delay increment per retry
            maxDelay: 300            // Maximum delay in seconds
        },
        UNAUTHORIZED: {
            status: 401,
            removeKey: true,         // Remove the API key on this error
            noRetry: false           // Still retry with other keys
        },
        // OpenRouter key/account quota or access denied (e.g. "Key limit exceeded")
        // Cycle API keys only — switching models with the same key will not help.
        FORBIDDEN: {
            status: 403,
            baseDelay: 2,
            maxDelay: 15,
            enableModelCycling: false
        },
        BAD_REQUEST: {
            status: 400,
            noRetry: true           // Don't retry on bad requests
        },
        // Model no longer available (e.g. OpenRouter 404, end of testing period)
        NOT_FOUND: {
            status: 404,
            modelUnavailableCooldownSeconds: 3600  // Long cooldown so we don't retry deprecated model
        }
    },

    // General retry settings
    GENERAL: {
        defaultDelay: 5,            // Default delay for other errors
        keysetCycleDelay: 60,       // Delay when cycling through all keys
        batchDelay: 30,             // Delay between consecutive batch requests
        modelCycleDelay: 30,        // Delay when cycling through models
        jitterRatio: 0.25,          // +/- percentage jitter applied to delays
        requestTimeoutSec: 45       // Per-request timeout to avoid hangs
    },

    // Model cycling settings for LOW tier
    MODEL_CYCLING: {
        enabled: true,              // Enable model cycling for LOW tier
        maxRetries: 2,              // Max retries per model before cycling
        perModelCooldownSeconds: 65,// Cooldown after 429 before using that model again
        allModelsCooldownPadding: 5 // Extra seconds to wait if all are cooling down
    }
};

const AI_CONFIG = {
    MODELS: {
        LOW: {
            // Dynamically create models array based on available environment variables
            models: (() => {
                const models = [];
                const seen = new Set();
                const getLowModelValue = (baseKey, idx) => {
                    const indexedValue = process.env[`${baseKey}_${idx}`];
                    if (indexedValue) return indexedValue;

                    // Keep backward compatibility: _1 falls back to legacy key
                    if (idx === 1) {
                        return process.env[baseKey];
                    }
                    return null;
                };
                const pushModel = (idx) => {
                    const name = getLowModelValue('AI_MODEL_LOW_NAME', idx);

                    if (!name || seen.has(name)) return;

                    const tokenValue = getLowModelValue('AI_MODEL_LOW_TOKEN', idx) || process.env.AI_MODEL_LOW_TOKEN;
                    const token = Number.parseInt(tokenValue);

                    const inputPriceValue = getLowModelValue('AI_MODEL_LOW_INPUT_PRICE', idx) || process.env.AI_MODEL_LOW_INPUT_PRICE;
                    const input_price = Number.parseFloat(inputPriceValue);

                    const outputPriceValue = getLowModelValue('AI_MODEL_LOW_OUTPUT_PRICE', idx) || process.env.AI_MODEL_LOW_OUTPUT_PRICE;
                    const output_price = Number.parseFloat(outputPriceValue);

                    const display = getLowModelValue('AI_MODEL_LOW_DISPLAY', idx) || process.env.AI_MODEL_LOW_DISPLAY;

                    models.push({ name, token, input_price, output_price, display });
                    seen.add(name);
                };
                // Support up to 20 configured LOW models
                for (let i = 1; i <= 20; i++) pushModel(i);
                return models;
            })(),
            type: process.env.AI_MODEL_LOW_TYPE,
            display: process.env.AI_MODEL_LOW_DISPLAY_1 || process.env.AI_MODEL_LOW_DISPLAY,
            prefix: {
                chat: process.env.AI_MODEL_LOW_PREFIX_CHAT,
                translate: process.env.AI_MODEL_LOW_PREFIX_TRANSLATE
            }
        },
        MEDIUM: {
            name: process.env.AI_MODEL_MEDIUM_NAME,
            token: Number.parseInt(process.env.AI_MODEL_MEDIUM_TOKEN),
            input_price: Number.parseFloat(process.env.AI_MODEL_MEDIUM_INPUT_PRICE),
            output_price: Number.parseFloat(process.env.AI_MODEL_MEDIUM_OUTPUT_PRICE),
            type: process.env.AI_MODEL_MEDIUM_TYPE,
            display: process.env.AI_MODEL_MEDIUM_DISPLAY,
            prefix: {
                chat: process.env.AI_MODEL_MEDIUM_PREFIX_CHAT,
                translate: process.env.AI_MODEL_MEDIUM_PREFIX_TRANSLATE
            }
        },
        HIGH: {
            name: process.env.AI_MODEL_HIGH_NAME,
            token: Number.parseInt(process.env.AI_MODEL_HIGH_TOKEN),
            input_price: Number.parseFloat(process.env.AI_MODEL_HIGH_INPUT_PRICE),
            output_price: Number.parseFloat(process.env.AI_MODEL_HIGH_OUTPUT_PRICE),
            type: process.env.AI_MODEL_HIGH_TYPE,
            display: process.env.AI_MODEL_HIGH_DISPLAY,
            prefix: {
                chat: process.env.AI_MODEL_HIGH_PREFIX_CHAT,
                translate: process.env.AI_MODEL_HIGH_PREFIX_TRANSLATE
            }
        },
        IMAGE_LOW: {
            name: process.env.AI_MODEL_IMAGE_LOW_NAME,
            price: Number.parseFloat(process.env.AI_MODEL_IMAGE_LOW_PRICE),
            size: process.env.AI_MODEL_IMAGE_LOW_SIZE,
            type: process.env.AI_MODEL_IMAGE_LOW_TYPE,
            display: process.env.AI_MODEL_IMAGE_LOW_DISPLAY,
            prefix: process.env.AI_MODEL_IMAGE_LOW_PREFIX
        },
        IMAGE_HIGH: {
            name: process.env.AI_MODEL_IMAGE_HIGH_NAME,
            price: Number.parseFloat(process.env.AI_MODEL_IMAGE_HIGH_PRICE),
            size: process.env.AI_MODEL_IMAGE_HIGH_SIZE,
            quality: process.env.AI_MODEL_IMAGE_HIGH_QUALITY,
            type: process.env.AI_MODEL_IMAGE_HIGH_TYPE,
            display: process.env.AI_MODEL_IMAGE_HIGH_DISPLAY,
            prefix: process.env.AI_MODEL_IMAGE_HIGH_PREFIX
        }
    }
};

// Avoid duplicate [AI_CONFIG] lines from OpenAI / ChatAi / TranslateAi / ImageAi constructors
let aiConfigLoggedOnce = false;

// Unified Retry Manager Class
class RetryManager {
    constructor() {
        this.resetCounters();
        this.modelCooldowns = new Map(); // modelName -> epoch seconds when available
        this.firstRetryAt = null;
    }

    resetCounters() {
        this.globalRetryCount = 0;
        this.modelRetryCount = 0;
        this.currentModelIndex = 0;
        this.lastErrorType = null;
    }

    // Determine error type based on status code
    getErrorType(error) {
        const status = error.status || error.code;
        const message = (error?.message || '').toLowerCase();

        for (const [type, config] of Object.entries(RETRY_CONFIG.ERROR_TYPES)) {
            if (Array.isArray(config.status)) {
                if (config.status.includes(status)) return { type, config };
            } else if (config.status === status) {
                return { type, config };
            }
        }
        // Map common network/JSON parse issues / unusable free-model replies to SERVER_ERROR for retries
        if (
            message.includes('invalid json') ||
            message.includes('unexpected end of json') ||
            message.includes('failed to fetch') ||
            message.includes('network') ||
            message.includes('timeout') ||
            message.includes('unusable ai response') ||
            message.includes('empty ai response')
        ) {
            return { type: 'SERVER_ERROR', config: RETRY_CONFIG.ERROR_TYPES.SERVER_ERROR };
        }
        return { type: 'UNKNOWN', config: { baseDelay: RETRY_CONFIG.GENERAL.defaultDelay } };
    }

    // Calculate retry delay based on error type and attempt count
    calculateRetryDelay(errorType, retryCount) {
        const config = RETRY_CONFIG.ERROR_TYPES[errorType];

        // Handle undefined config for unknown error types
        if (!config) {
            // Unknown errors still retry with default delay
            return RETRY_CONFIG.GENERAL.defaultDelay;
        }

        switch (errorType) {
            case 'RATE_LIMIT':
                return Math.min(
                    config.baseDelay * Math.pow(config.exponentialBase, retryCount),
                    config.maxDelay
                );
            case 'SERVER_ERROR':
                return Math.min(
                    config.baseDelay + retryCount * config.increment,
                    config.maxDelay
                );
            default:
                // Retry other/unknown errors with at least base delay
                return (config.baseDelay || RETRY_CONFIG.GENERAL.defaultDelay);
        }
    }

    // Return jittered delay to avoid thundering herd
    jitterDelay(seconds) {
        const ratio = RETRY_CONFIG.GENERAL.jitterRatio || 0;
        if (!ratio) return seconds;
        const min = 1 - ratio;
        const max = 1 + ratio;
        const factor = Math.random() * (max - min) + min;
        const s = Math.max(1, Math.round(seconds * factor));
        return s;
    }

    // Check if should cycle models for LOW tier
    shouldCycleModel(modelTier, errorType) {
        return modelTier === 'LOW' &&
            errorType === 'RATE_LIMIT' &&
            RETRY_CONFIG.MODEL_CYCLING.enabled &&
            this.modelRetryCount < (AI_CONFIG.MODELS.LOW.models.length * RETRY_CONFIG.MODEL_CYCLING.maxRetries);
    }

    // Check if should continue retrying
    shouldRetry(errorType) {
        const config = RETRY_CONFIG.ERROR_TYPES[errorType];
        if (config?.noRetry) return false;

        const maxRetries = this.getMaxRetries();
        return this.globalRetryCount < maxRetries;
    }

    getMaxRetries() {
        return RETRY_CONFIG.MAX_RETRIES_PER_KEYSET;
    }

    // Wait for specified seconds
    async waitSeconds(seconds) {
        return new Promise(resolve => setTimeout(resolve, seconds * 1000));
    }

    // Log retry attempt
    logRetry() {
        //debugLog(`[RETRY] ${errorType} Error: ${error.status || error.code} - ${error.message}`);
        //debugLog(`[RETRY] Global: ${this.globalRetryCount}, Model: ${this.modelRetryCount}, Delay: ${delay}s`);
    }

    // Mark a model as cooling down for given seconds
    setModelCooldown(modelName, seconds) {
        if (!modelName || !Number.isFinite(seconds)) return;
        const availableAt = Math.floor(Date.now() / 1000) + Math.max(1, Math.round(seconds));
        this.modelCooldowns.set(modelName, availableAt);
    }

    // Check if model is available (not cooling down)
    isModelAvailable(modelName) {
        if (!this.modelCooldowns.has(modelName)) return true;
        const availableAt = this.modelCooldowns.get(modelName);
        return Math.floor(Date.now() / 1000) >= availableAt;
    }

    // Find next available model index not in cooldown; returns null if none
    nextAvailableModelIndex(startIndex, models) {
        if (!Array.isArray(models) || models.length === 0) return null;
        const n = models.length;
        for (let i = 1; i <= n; i++) {
            const idx = (startIndex + i) % n;
            const m = models[idx];
            if (!m || !m.name) continue;
            if (this.isModelAvailable(m.name)) return idx;
        }
        return null;
    }

    // Get min remaining cooldown seconds among models
    minCooldownRemaining(models) {
        let now = Math.floor(Date.now() / 1000);
        let minRemain = Infinity;
        for (const m of (models || [])) {
            const t = this.modelCooldowns.get(m?.name);
            if (!t) continue;
            const remain = t - now;
            if (remain > 0 && remain < minRemain) minRemain = remain;
        }
        if (!Number.isFinite(minRemain)) return 0;
        return Math.max(1, Math.round(minRemain));
    }
}

const adminSecrets = parseAdminSecrets(process.env.ADMIN_SECRET);
const isAdminUser = (userid) => Boolean(userid) && adminSecrets.includes(userid);
const TRANSLATE_LIMIT_PERSONAL = [2500, 100_000, 150_000, 250_000, 350_000, 550_000, 650_000, 750_000];

// Analysis report and processing limits for large files
const ANALYSIS_REPORT_LIMITS = {
    // Character count thresholds for analysis report simplification
    SIZE_THRESHOLDS: {
        VERY_LARGE: 2_000_000,       // 2M chars - simplified time estimation
        LARGE: 500_000               // 500k chars - rough time estimation
    },

    // Time estimation parameters
    TIME_ESTIMATION: {
        CHARS_PER_HOUR: 200_000,     // Rough chars processed per hour for large files
        FILE_PROCESSING_BASE_TIME: 30 // Base seconds for file processing
    }
};

// Text processing constants
const TEXT_PROCESSING_CONSTANTS = {
    CHUNK_SIZE: 512,                 // 512B micro-chunks for true non-blocking processing
    MAX_CHUNKS: 20_000,               // Maximum chunks to process before stopping
    PROGRESS_LOG_INTERVAL: 200,      // Log progress every N chunks
    YIELD_INTERVAL: 5                // Yield every N chunks for better responsiveness
};

// Glossary generation limits to prevent excessive API calls for large files
const GLOSSARY_GENERATION_LIMITS = {
    // Character count thresholds for adaptive sampling
    SIZE_THRESHOLDS: {
        EXTREMELY_LARGE: 5_000_000,  // 5M chars - minimal sampling
        VERY_LARGE: 2_000_000,       // 2M chars - limited sampling
        LARGE: 1_000_000,            // 1M chars - moderate sampling
        MEDIUM_LARGE: 500_000        // 500k chars - standard sampling
    },

    // Maximum samples per size category
    MAX_SAMPLES: {
        EXTREMELY_LARGE: 5,          // 5 samples for >5M chars
        VERY_LARGE: 10,              // 10 samples for 2-5M chars
        LARGE: 15,                   // 15 samples for 1-2M chars
        MEDIUM_LARGE: 20,            // 20 samples for 500k-1M chars
        SMALL: 30                    // 30 samples max for smaller files
    },

    // Sampling intervals (0-based indices)
    SAMPLING_INTERVALS: {
        EXTREMELY_LARGE: 10,         // Every 10th chunk for >5M chars (0-based: 9)
        VERY_LARGE: 6,               // Every 6th chunk for 1-2M chars (0-based: 5)
        MEDIUM_LARGE: 4,             // Every 4th chunk for 500k-1M chars (0-based: 3)
        SMALL: 3                     // Every 3rd chunk for smaller files (0-based: 2)
    }
};

// File processing limits for CentOS VPS environment
const FILE_PROCESSING_LIMITS = {
    // File size limits in MB
    MAX_FILE_SIZE: {
        PDF: 50,      // 50MB for PDF files
        DOCX: 25,     // 25MB for DOCX files  
        IMAGE: 20,    // 20MB for image files
        TEXT: 10      // 10MB for text files
    },

    // Processing time limits in seconds
    MAX_PROCESSING_TIME: {
        PDF: 120,     // 2 minutes for PDF
        DOCX: 60,     // 1 minute for DOCX
        IMAGE: 180,   // 3 minutes for OCR
        TEXT: 30      // 30 seconds for text
    },

    // Memory limits for processing
    MAX_MEMORY_USAGE: 512 * 1024 * 1024, // 512MB

    // Supported file extensions
    SUPPORTED_EXTENSIONS: {
        PDF: ['pdf'],
        DOCX: ['docx'],
        IMAGE: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'tiff', 'webp'],
        TEXT: ['txt']
    }
};

const variables = {};
const gameName = function (params = {}) {
    return resolveGameName(params, 'openai.game_name', '【OpenAi】');
}

const gameType = function () {
    return 'funny:openai:hktrpg'
}
const prefixs = function () {
    return [{
        first: /^\.chat$|^([.]ai)|(^[.]aim)|(^[.]aih)|(^[.]ait)|(^[.]aitm)|(^[.]aith)|(^[.]aimage)|(^[.]aimageh)$/i,
        second: null
    }]
}
const getHelpMessage = function (params = {}) {
    return resolveHelp(params, 'openai.help');
}
const initialize = function () {
    return variables;
}

class OpenAI {
    constructor() {
        this.apiKeys = [];
        this.addApiKey();
        this.watchEnvironment();
        this.configuration = {
            apiKey: this.apiKeys[0]?.apiKey,
            baseURL: this.apiKeys[0]?.baseURL,
        };
        // CI / Worker without AI_MODEL_* env: still load module for help / routing.
        this.model = AI_CONFIG.MODELS.LOW.models?.[0]?.name || '';
        this.retryManager = new RetryManager();
        this._locale = i18n.DEFAULT_LOCALE;
        this.currentApiKeyIndex = 0;
        if (this.apiKeys.length === 0) return;
        this.openai = new OpenAIApi(this.configuration);
    }

    getAiT() {
        return i18n.createTranslator(this._locale || i18n.DEFAULT_LOCALE);
    }

    getPatreonLevelLabel(lv) {
        const t = this.getAiT();
        const level = Number(lv) || 0;
        return level > 0
            ? t('common.patreon.level_vip', { lv: level })
            : t('common.patreon.level_free');
    }

    addApiKey() {
        if (globalThis.window !== undefined) return;
        this.apiKeys = [];
        let base = 0;
        for (let index = 1; index < 100; index++) {
            if (index % 10 === 0) base++;
            if (!process.env[`OPENAI_SECRET_${index}`]) continue;
            this.apiKeys.push({
                apiKey: process.env[`OPENAI_SECRET_${index}`],
                baseURL: process.env[`OPENAI_BASEPATH_${base}1_${base + 1}0`]
                    || process.env.OPENAI_BASEPATH
                    || 'https://api.openai.com/v1'
            });
        }
    }

    // Safe startup dump for comparing prod/test (never logs full secrets)
    logAiStartupConfig(reason = 'startup') {
        if (process.env.ROLL_WORKER_TEST_NO_OPENAI === 'true') return;
        if (reason === 'startup' && aiConfigLoggedOnce) return;
        if (reason === 'startup') aiConfigLoggedOnce = true;

        const role = process.env.ROLL_WORKER_MODE === 'true' ? 'roll-worker' : 'gateway';
        const keySummaries = (this.apiKeys || []).map((entry, index) => {
            const secret = String(entry?.apiKey || '');
            const tip = secret.length >= 8
                ? `${secret.slice(0, 4)}…${secret.slice(-4)}`
                : '(empty/short)';
            let host = '';
            try {
                host = new URL(entry.baseURL).host;
            } catch {
                host = String(entry?.baseURL || '');
            }
            return `#${index + 1}:${tip}@${host}`;
        });

        const lowModels = (AI_CONFIG.MODELS.LOW?.models || []).map((model, index) => (
            `${index + 1}:${model.name}`
        ));

        const keysPart = keySummaries.length > 0 ? keySummaries.join(', ') : 'none';
        const modelsPart = lowModels.length > 0 ? lowModels.join(', ') : 'none';
        const medium = AI_CONFIG.MODELS.MEDIUM?.name || 'none';
        const high = AI_CONFIG.MODELS.HIGH?.name || 'none';
        const sort = process.env.OPENROUTER_SORT || 'throughput(default)';
        const ignore = process.env.OPENROUTER_IGNORE_PROVIDERS || 'none';
        const fallbacks = process.env.OPENROUTER_MODEL_FALLBACKS || 'true(default)';

        console.log(
            `[AI_CONFIG] ${reason} | role=${role} | keys=${this.apiKeys.length} (${keysPart}) | ` +
            `LOW=[${modelsPart}] | MEDIUM=${medium} | HIGH=${high} | ` +
            `sort=${sort} | ignore=${ignore} | modelFallbacks=${fallbacks}`
        );
    }

    watchEnvironment() {
        // CI / Docker images often have no .env; fs.watch throws ENOENT and would
        // prevent the whole openai module from loading on Roll Worker.
        if (!fs2.existsSync('.env')) return;
        // Contract tests strip secrets; do not let .env watch re-inject live keys.
        if (process.env.ROLL_WORKER_TEST_NO_OPENAI === 'true') return;
        try {
            fs2.watch('.env', (eventType) => {
                if (eventType === 'change') {
                    try {
                        let tempEnv = dotenv.config({ override: false, quiet: true })
                        if (tempEnv.parsed) {
                            // Only update OpenAI-related environment variables to avoid breaking cluster manager
                            const openaiPrefixes = ['OPENAI_', 'AI_MODEL_', 'OPENROUTER_'];
                            for (const [key, value] of Object.entries(tempEnv.parsed)) {
                                if (openaiPrefixes.some(prefix => key.startsWith(prefix))) {
                                    process.env[key] = value;
                                }
                            }
                            stripOpenAiSecrets();
                            if (process.env.DEBUG) debugLog(`.env Changed - Updated OpenAI environment variables`)
                            this.currentApiKeyIndex = 0;
                            this.retryManager.resetCounters();
                            this.addApiKey();
                            this.logAiStartupConfig('env-reload');
                            if (this.apiKeys.length === 0) return;
                            this.openai = new OpenAIApi({
                                apiKey: this.apiKeys[0]?.apiKey,
                                baseURL: this.apiKeys[0]?.baseURL,
                            });
                        }
                    } catch (error) {
                        console.error('Error reloading .env file:', error.message);
                    }
                }
            });
        } catch (error) {
            console.error('Error watching .env file:', error.message);
        }
    }

    // OpenRouter provider routing prefs
    // https://openrouter.ai/docs/guides/routing/provider-selection
    getOpenRouterProviderPrefs() {
        if (!this.isCurrentUsingOpenRouter()) return null;

        const prefs = {};
        const rawIgnore = process.env.OPENROUTER_IGNORE_PROVIDERS;
        if (rawIgnore) {
            const ignore = rawIgnore
                .split(/[,;\s]+/)
                .map(s => s.trim())
                .filter(s => s.length > 0);
            if (ignore.length > 0) prefs.ignore = ignore;
        }

        // Free endpoints are flaky; prefer throughput over cheapest-by-default routing
        const sortRaw = (process.env.OPENROUTER_SORT || 'throughput').trim().toLowerCase();
        if (sortRaw && sortRaw !== 'none' && sortRaw !== 'off') {
            prefs.sort = sortRaw;
        }

        const allowFallbacksEnv = process.env.OPENROUTER_ALLOW_FALLBACKS;
        if (allowFallbacksEnv === undefined || allowFallbacksEnv === '') {
            prefs.allow_fallbacks = true;
        } else {
            prefs.allow_fallbacks = !/^(0|false|no|off)$/i.test(String(allowFallbacksEnv).trim());
        }

        const minThroughput = Number.parseFloat(process.env.OPENROUTER_PREFERRED_MIN_THROUGHPUT);
        if (Number.isFinite(minThroughput) && minThroughput > 0) {
            prefs.preferred_min_throughput = minThroughput;
        }

        return Object.keys(prefs).length > 0 ? prefs : null;
    }

    // OpenRouter model-level fallbacks within one request (rate limit / downtime / moderation)
    // https://openrouter.ai/docs/guides/routing/model-fallbacks
    getOpenRouterModelFallbacks(currentModelName, modelTier = 'LOW', { minToken = null } = {}) {
        if (!this.isCurrentUsingOpenRouter()) return null;
        const disabled = process.env.OPENROUTER_MODEL_FALLBACKS;
        if (disabled !== undefined && disabled !== '' && /^(0|false|no|off)$/i.test(String(disabled).trim())) {
            return null;
        }
        if (modelTier !== 'LOW' || !AI_CONFIG.MODELS.LOW?.models?.length) return null;

        const fallbacks = AI_CONFIG.MODELS.LOW.models
            .filter(m => m?.name && m.name !== currentModelName)
            .filter(m => minToken == null || (m.token && m.token >= minToken))
            .map(m => m.name);
        return fallbacks.length > 0 ? fallbacks : null;
    }

    // Hide/disable reasoning tokens (many free models still leak CoT into content; cleaned separately)
    getOpenRouterReasoningPrefs() {
        return {
            effort: 'none',
            exclude: true,
            enabled: false
        };
    }

    applyOpenRouterRequestExtras(payload, { currentModelName, modelTier = 'LOW', minToken = null } = {}) {
        if (!payload || !this.isCurrentUsingOpenRouter()) return payload;

        payload.reasoning = this.getOpenRouterReasoningPrefs();

        const providerPrefs = this.getOpenRouterProviderPrefs();
        if (providerPrefs) payload.provider = providerPrefs;

        const fallbacks = this.getOpenRouterModelFallbacks(currentModelName, modelTier, { minToken });
        if (fallbacks) payload.models = fallbacks;

        return payload;
    }

    isCurrentUsingOpenRouter() {
        if (!this.apiKeys || this.apiKeys.length === 0) return false;
        const idx = (typeof this.currentApiKeyIndex === 'number') ? this.currentApiKeyIndex : 0;
        const baseURL = this.apiKeys[idx] && this.apiKeys[idx].baseURL;
        return typeof baseURL === 'string' && baseURL.toLowerCase().includes('openrouter');
    }

    // Prefer message.content only — never treat reasoning fields as the user-facing answer
    extractChatCompletionText(response) {
        if (response?.status === 200 && (typeof response.data === 'string' || response.data instanceof String)) {
            const dataStr = response.data;
            const dataArray = dataStr.split('\n\n').filter(Boolean);
            const contents = [];
            for (const str of dataArray) {
                try {
                    const obj = JSON.parse(str.slice(6));
                    const piece = obj?.choices?.[0]?.delta?.content ?? '';
                    if (piece) contents.push(piece);
                } catch {
                    // ignore malformed chunk
                }
            }
            return contents.join('');
        }
        return response?.choices?.[0]?.message?.content || '';
    }

    // Light cleanup safe for translate / glossary JSON (no paragraph truncation)
    stripAiNoise(text) {
        if (!text || typeof text !== 'string') return text;
        return text
            .replaceAll(/<(thinking|think)>[\s\S]*?<\/(thinking|think)>/gi, '')
            .replaceAll(/^User Safety:\s*\S+\s*$/gim, '')
            .trim();
    }

    // Translation-specific cleanup: strip leaked prompt markers / leading CoT (keep mid-doc --- HRs)
    cleanTranslateOutput(text) {
        if (!text || typeof text !== 'string') return text;
        let cleaned = this.stripAiNoise(text);

        cleaned = cleaned
            .replaceAll(/<\/?(?:PREVIOUS_CONTEXT|NEXT_CONTEXT|TEXT_TO_TRANSLATE|GLOSSARY)\b[^>]*>/gi, '')
            .replaceAll(/^\s*(?:PREVIOUS_CONTEXT|NEXT_CONTEXT|TEXT_TO_TRANSLATE)\s*:?\s*$/gim, '')
            .trim();

        // Strip leading/trailing --- delimiter lines only (line-based to avoid ReDoS)
        const lines = cleaned.split('\n');
        while (lines.length > 0 && /^\s*---\s*$/.test(lines[0])) {
            lines.shift();
        }
        while (lines.length > 0 && /^\s*---\s*$/.test(lines.at(-1))) {
            lines.pop();
        }
        cleaned = lines.join('\n').trim();

        // If model wrapped the whole answer in a translate tag, unwrap it
        const wrapped = cleaned.match(/^<TEXT_TO_TRANSLATE>\s*([\s\S]*?)\s*<\/TEXT_TO_TRANSLATE>$/i);
        if (wrapped) cleaned = wrapped[1].trim();

        // Drop English CoT preamble only; keep all following translated paragraphs
        const cotLine = /(?:We need to follow the rules|The user says|That's a greeting|It's non-TRPG|So respond with|Probably "|User Safety:)/i;
        if (cotLine.test(cleaned) && /[\u4E00-\u9FFF]/.test(cleaned)) {
            const bodyLines = cleaned.split('\n');
            let startIdx = 0;
            for (let i = 0; i < bodyLines.length; i++) {
                const line = bodyLines[i].trim();
                if (!line) continue;
                if (cotLine.test(line) && !/[\u4E00-\u9FFF]/.test(line)) {
                    startIdx = i + 1;
                    continue;
                }
                if (/[\u4E00-\u9FFF]/.test(line)) {
                    startIdx = i;
                    break;
                }
            }
            cleaned = bodyLines.slice(startIdx).join('\n').trim();
        }

        return cleaned;
    }

    // Prefer JSON body when free models prepend English CoT before glossary output
    extractGlossaryJsonText(text) {
        const cleaned = this.stripAiNoise(text);
        if (!cleaned || typeof cleaned !== 'string') return cleaned;
        const startBrace = cleaned.indexOf('{');
        const startBracket = cleaned.indexOf('[');
        const startIdx = (startBrace === -1)
            ? startBracket
            : (startBracket === -1 ? startBrace : Math.min(startBrace, startBracket));
        return startIdx > 0 ? cleaned.slice(startIdx) : cleaned;
    }

    // Chat-only: also strip common free-model English CoT before the real reply
    cleanAiResponse(text) {
        if (!text || typeof text !== 'string') return text;

        let cleaned = this.stripAiNoise(text);

        const cotMarker = /(?:We need to follow the rules|The user says|That's a greeting|It's non-TRPG|So respond with|Probably "|User Safety:)/i;
        if (cotMarker.test(cleaned)) {
            const paragraphs = cleaned.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
            if (paragraphs.length >= 2) {
                const last = paragraphs.at(-1);
                if (last && !cotMarker.test(last)) {
                    cleaned = last;
                }
            } else {
                const lines = cleaned.split('\n').map(l => l.trim()).filter(Boolean);
                if (lines.length >= 2) {
                    const lastLine = lines.at(-1);
                    const earlier = lines.slice(0, -1).join('\n');
                    if (cotMarker.test(earlier) && lastLine && !cotMarker.test(lastLine)) {
                        cleaned = lastLine;
                    }
                }
            }
        }

        return cleaned.trim();
    }

    // Backward-compatible alias — light strip only (safe for JSON / long text)
    removeThinkingTags(text) {
        return this.stripAiNoise(text);
    }

    isUnusableAiResponse(text) {
        if (!text || typeof text !== 'string') return true;
        const t = text.trim();
        if (!t) return true;
        if (/^User Safety:\s*\S+$/i.test(t)) return true;
        // Pure leaked English meta-reasoning with no usable reply
        if (
            /(?:We need to follow the rules|That's a greeting|So respond with)/i.test(t)
            && !/[\u4E00-\u9FFF]/.test(t)
            && t.length < 800
        ) {
            return true;
        }
        return false;
    }

    // Handle API key cycling and removal
    handleApiKeyError(error) {
        const { type } = this.retryManager.getErrorType(error);

        if (type === 'UNAUTHORIZED') {
            console.error('Removing unauthorized API key at index', this.currentApiKeyIndex);
            this.apiKeys.splice(this.currentApiKeyIndex, 1);
            if (this.currentApiKeyIndex >= this.apiKeys.length) {
                this.currentApiKeyIndex = 0;
            }
        } else {
            this.currentApiKeyIndex = (this.currentApiKeyIndex + 1) % this.apiKeys.length;
        }

        if (this.apiKeys.length > 0) {
            this.openai = new OpenAIApi({
                apiKey: this.apiKeys[this.currentApiKeyIndex].apiKey,
                baseURL: this.apiKeys[this.currentApiKeyIndex].baseURL,
            });
        }
    }

    // Get current model for specified tier
    getCurrentModel(modelTier) {
        if (modelTier === 'LOW' && AI_CONFIG.MODELS.LOW.models && AI_CONFIG.MODELS.LOW.models.length > 0) {
            // Ensure the index is within bounds
            const validIndex = this.retryManager.currentModelIndex % AI_CONFIG.MODELS.LOW.models.length;
            const model = AI_CONFIG.MODELS.LOW.models[validIndex];
            if (model) {
                return model;
            }
            // Fallback to first model if current index is invalid
            console.warn(`[MODEL_CYCLE] Invalid model index ${this.retryManager.currentModelIndex}, falling back to first model`);
            this.retryManager.currentModelIndex = 0;
            return AI_CONFIG.MODELS.LOW.models[0];
        }
        return AI_CONFIG.MODELS[modelTier];
    }

    // Get current model for translation with TOKEN limit filter
    getCurrentModelForTranslation(modelTier) {
        debugLog(`[GLOSSARY_DEBUG] getCurrentModelForTranslation called with modelTier: ${modelTier}`);

        if (modelTier === 'LOW' && AI_CONFIG.MODELS.LOW.models && AI_CONFIG.MODELS.LOW.models.length > 0) {
            debugLog(`[GLOSSARY_DEBUG] LOW tier has ${AI_CONFIG.MODELS.LOW.models.length} models, filtering for TOKEN >= 10000`);

            // Filter models with TOKEN >= 10000
            const validModels = AI_CONFIG.MODELS.LOW.models.filter(model =>
                model.token && model.token >= 10_000
            );

            debugLog(`[GLOSSARY_DEBUG] Found ${validModels.length} valid models with TOKEN >= 10000:`, validModels.map(m => `${m.name}(${m.token})`).join(', '));

            if (validModels.length === 0) {
                console.error(`[GLOSSARY_DEBUG] No LOW models with TOKEN >= 10000 found. Available models: ${AI_CONFIG.MODELS.LOW.models.map(m => `${m.name}(${m.token})`).join(', ')}`);
                return null;
            }

            // Use the same cycling logic but with filtered models
            const validIndex = this.retryManager.currentModelIndex % validModels.length;
            const model = validModels[validIndex];
            debugLog(`[GLOSSARY_DEBUG] Selected model index ${validIndex}/${validModels.length - 1}: ${model?.name || 'NONE'}`);

            if (model) {
                debugLog(`[GLOSSARY_DEBUG] Returning selected model: ${model.name} (${model.token} tokens)`);
                return model;
            }
            // Fallback to first valid model if current index is invalid
            console.warn(`[GLOSSARY_DEBUG] Invalid model index ${this.retryManager.currentModelIndex}, falling back to first valid model`);
            this.retryManager.currentModelIndex = 0;
            const fallbackModel = validModels[0];
            debugLog(`[GLOSSARY_DEBUG] Fallback model: ${fallbackModel?.name || 'NONE'}`);
            return fallbackModel;
        }

        // For other tiers (MEDIUM, HIGH), return the config directly
        debugLog(`[GLOSSARY_DEBUG] Using non-LOW tier model: ${modelTier}`);
        const modelConfig = AI_CONFIG.MODELS[modelTier];
        debugLog(`[GLOSSARY_DEBUG] Model config:`, modelConfig ? `${modelConfig.display || modelTier}` : 'NONE');
        return modelConfig;
    }

    // Cycle through LOW tier models with cooldown awareness
    async cycleModel() {
        if (!AI_CONFIG.MODELS.LOW.models || AI_CONFIG.MODELS.LOW.models.length === 0) {
            console.error('[MODEL_CYCLE] No LOW models available for cycling');
            return { waitedSeconds: 0 };
        }

        this.retryManager.modelRetryCount++;

        const models = AI_CONFIG.MODELS.LOW.models;
        const currentIndex = this.retryManager.currentModelIndex;
        const nextIdx = this.retryManager.nextAvailableModelIndex(currentIndex, models);

        if (nextIdx === null) {
            const minRemain = this.retryManager.minCooldownRemaining(models) + (RETRY_CONFIG.MODEL_CYCLING.allModelsCooldownPadding || 0);
            const wait = this.retryManager.jitterDelay(minRemain);
            //debugLog(`[MODEL_CYCLE] All LOW models cooling down; waiting ${wait}s before retrying`);
            await this.retryManager.waitSeconds(wait);
            return { waitedSeconds: wait };
        }

        this.retryManager.currentModelIndex = nextIdx;
        const currentModel = models[this.retryManager.currentModelIndex];

        if (currentModel) {
            //debugLog(`[MODEL_CYCLE] Cycling to LOW model ${this.retryManager.currentModelIndex + 1}/${models.length}: ${currentModel.display} (${currentModel.name})`);
        } else {
            console.error(`[MODEL_CYCLE] Invalid model at index ${this.retryManager.currentModelIndex}`);
            this.retryManager.currentModelIndex = 0; // Reset to first model
        }
        return { waitedSeconds: 0 };
    }

    // Cycle through LOW tier models for translation with TOKEN >= 10000 filter
    async cycleModelForTranslation() {
        if (!AI_CONFIG.MODELS.LOW.models || AI_CONFIG.MODELS.LOW.models.length === 0) {
            console.error('[TRANSLATE_MODEL_CYCLE] No LOW models available for cycling');
            return { waitedSeconds: 0 };
        }

        // Filter models with TOKEN >= 10000
        const validModels = AI_CONFIG.MODELS.LOW.models.filter(model =>
            model.token && model.token >= 10_000
        );

        if (validModels.length === 0) {
            console.error(`[TRANSLATE_MODEL_CYCLE] No LOW models with TOKEN >= 10000 found. Available models: ${AI_CONFIG.MODELS.LOW.models.map(m => `${m.name}(${m.token})`).join(', ')}`);
            return { waitedSeconds: 0 };
        }

        this.retryManager.modelRetryCount++;

        const currentIndex = this.retryManager.currentModelIndex;
        const nextIdx = this.retryManager.nextAvailableModelIndex(currentIndex, validModels);

        if (nextIdx === null) {
            const minRemain = this.retryManager.minCooldownRemaining(validModels) + (RETRY_CONFIG.MODEL_CYCLING.allModelsCooldownPadding || 0);
            const wait = this.retryManager.jitterDelay(minRemain);
            //debugLog(`[TRANSLATE_MODEL_CYCLE] All valid LOW models cooling down; waiting ${wait}s before retrying`);
            await this.retryManager.waitSeconds(wait);
            return { waitedSeconds: wait };
        }

        this.retryManager.currentModelIndex = nextIdx;
        const currentModel = validModels[this.retryManager.currentModelIndex];

        if (currentModel) {
            //debugLog(`[TRANSLATE_MODEL_CYCLE] Cycling to valid LOW model ${this.retryManager.currentModelIndex + 1}/${validModels.length}: ${currentModel.display} (${currentModel.name}) - TOKEN: ${currentModel.token}`);
        } else {
            console.error(`[TRANSLATE_MODEL_CYCLE] Invalid model at index ${this.retryManager.currentModelIndex}`);
            this.retryManager.currentModelIndex = 0; // Reset to first model
        }
        return { waitedSeconds: 0 };
    }

    // Unified error handling with retry logic
    async handleApiError(error, retryFunction, modelTier, isTranslation = false, ...args) {
        const { type: errorType } = this.retryManager.getErrorType(error);

        // Check if we should stop retrying
        if (!this.retryManager.shouldRetry(errorType)) {
            this.retryManager.resetCounters();
            return this.generateErrorMessage(error, errorType, modelTier);
        }

        this.retryManager.globalRetryCount++;

        // Key/account quota (403): cycle API keys only — model switching cannot fix a dead key limit
        if (errorType === 'FORBIDDEN') {
            const keyCount = Math.max(1, this.apiKeys?.length || 1);
            // After one full key cycle, stop — further retries just spam OpenRouter
            if (this.retryManager.globalRetryCount >= keyCount) {
                this.retryManager.resetCounters();
                return this.generateErrorMessage(error, errorType, modelTier);
            }
            this.handleApiKeyError(error);
            const delay = this.retryManager.jitterDelay(
                this.retryManager.calculateRetryDelay(errorType, this.retryManager.globalRetryCount)
            );
            this.retryManager.logRetry();
            await this.retryManager.waitSeconds(delay);
            return await retryFunction.apply(this, args);
        }

        // Handle model cycling for LOW tier: rate limits, NOT_FOUND (e.g. model deprecated/404), server/unknown errors
        const shouldCycle = this.retryManager.shouldCycleModel(modelTier, errorType) ||
            (modelTier === 'LOW' && (errorType === 'SERVER_ERROR' || errorType === 'UNKNOWN' || errorType === 'NOT_FOUND'));
        if (shouldCycle) {
            // Put the failed model on cooldown to avoid immediate reuse
            const failedModel = isTranslation ? this.getCurrentModelForTranslation(modelTier) : this.getCurrentModel(modelTier);
            if (failedModel?.name) {
                const headerRetryAfter = Number.parseInt(error?.response?.headers?.['retry-after'] || error?.headers?.['retry-after']);
                let coolSeconds = Number.isFinite(headerRetryAfter) && headerRetryAfter > 0
                    ? headerRetryAfter
                    : (RETRY_CONFIG.MODEL_CYCLING.perModelCooldownSeconds || 60);
                // Use long cooldown for NOT_FOUND (model no longer available) so we don't retry deprecated model
                if (errorType === 'NOT_FOUND') {
                    const notFoundConfig = RETRY_CONFIG.ERROR_TYPES.NOT_FOUND;
                    coolSeconds = notFoundConfig?.modelUnavailableCooldownSeconds ?? 3600;
                }
                this.retryManager.setModelCooldown(failedModel.name, coolSeconds);
            }

            const { waitedSeconds } = isTranslation ? await this.cycleModelForTranslation() : await this.cycleModel();
            // Prefer Retry-After header if present; else default modelCycleDelay
            const headerRetryAfter = Number.parseInt(error?.response?.headers?.['retry-after'] || error?.headers?.['retry-after']);
            let delay = Number.isFinite(headerRetryAfter) && headerRetryAfter > 0
                ? headerRetryAfter
                : RETRY_CONFIG.GENERAL.modelCycleDelay;
            delay = this.retryManager.jitterDelay(delay);
            this.retryManager.logRetry();
            if (!waitedSeconds) {
                await this.retryManager.waitSeconds(delay);
            }
            return await retryFunction.apply(this, args);
        }

        // Handle API key cycling
        this.handleApiKeyError(error);

        // Calculate and apply retry delay
        const retryCount = Math.floor(this.retryManager.globalRetryCount / this.apiKeys.length);
        let delay = this.retryManager.calculateRetryDelay(errorType, retryCount);
        // Respect Retry-After header if provided by provider
        const headerRetryAfter = Number.parseInt(error?.response?.headers?.['retry-after'] || error?.headers?.['retry-after']);
        if (Number.isFinite(headerRetryAfter) && headerRetryAfter > 0) {
            delay = headerRetryAfter;
        }
        delay = this.retryManager.jitterDelay(delay);

        this.retryManager.logRetry();

        // Apply additional delay for keyset cycling
        if (this.retryManager.globalRetryCount % this.apiKeys.length === 0) {
            await this.retryManager.waitSeconds(this.retryManager.jitterDelay(RETRY_CONFIG.GENERAL.keysetCycleDelay));
        } else {
            await this.retryManager.waitSeconds(delay);
        }

        return await retryFunction.apply(this, args);
    }

    // Generate error message for final failure (never expose provider URLs / key IDs / raw dumps)
    generateErrorMessage(error, errorType, modelTier) {
        const t = this.getAiT();

        const providerMessage = error?.error?.message || error?.message || '';
        if (providerMessage) {
            // Never log OpenRouter key-manage URLs (contain key fingerprints)
            const safeMessage = String(providerMessage)
                .replaceAll(/https?:\/\/openrouter\.ai\/\S+/gi, '[openrouter-url-redacted]')
                .replaceAll(/\b[a-f0-9]{32,}\b/gi, '[id-redacted]');
            console.error('[AI_API_ERROR]', {
                errorType,
                modelTier,
                status: error?.status ?? error?.code ?? null,
                keyIndex: this.currentApiKeyIndex,
                keyCount: this.apiKeys?.length || 0,
                message: safeMessage
            });
        }

        if (errorType === 'RATE_LIMIT') {
            const modelInfo = modelTier === 'LOW'
                ? t('openai.rate_limit_low_models', { count: AI_CONFIG.MODELS.LOW.models.length })
                : t('openai.rate_limit_single_model');
            return t('openai.rate_limit_exhausted', {
                keyCount: this.apiKeys.length,
                modelInfo,
                retries: this.retryManager.globalRetryCount
            });
        }

        if (errorType === 'FORBIDDEN' || /limit exceeded|quota|insufficient|credit/i.test(String(providerMessage))) {
            return t('openai.error_quota');
        }

        if (errorType === 'UNAUTHORIZED') {
            return t('openai.error_unauthorized');
        }

        if (errorType === 'NOT_FOUND') {
            return t('openai.error_model_unavailable');
        }

        return t('openai.error_generic');
    }
}

class ImageAi extends OpenAI {
    constructor() {
        super();
    }
    async handleImageAi(inputStr, imageModelType) {
        let input = inputStr.replace(/^\.aimage[h]?/i, '');
        try {
            const imageConfig = {
                "model": AI_CONFIG.MODELS[imageModelType].name,
                "prompt": `${input}`,
                "n": 1,
                "size": AI_CONFIG.MODELS[imageModelType].size
            };

            if (imageModelType === 'IMAGE_HIGH' && AI_CONFIG.MODELS[imageModelType].quality) {
                imageConfig.quality = AI_CONFIG.MODELS[imageModelType].quality;
            }

            let response = await imagePool.run(() => this.openai.images.generate(imageConfig));
            response = await this.handleImage(response, input);
            this.retryManager.resetCounters();
            return response;
        } catch (error) {
            return await this.handleApiError(error, this.handleImageAi, imageModelType, false, inputStr);
        }
    }
    handleImage(data, input) {
        if (data?.data?.length === 0) return this.getAiT()('openai.image_no_output');
        let response = `${input}:\n`;
        for (let index = 0; index < data.data.length; index++) {
            response += data.data[index].url + "\n";
        }
        return response;
    }
}

class TranslateAi extends OpenAI {
    constructor() {
        super();
    }

    // Helper method to send Discord progress messages
    async sendProgressMessage(discordMessage, userid, message) {
        if (discordMessage && discordMessage.channel && typeof discordMessage.channel.send === 'function') {
            await discordMessage.channel.send(`<@${userid}>\n${message}`);
        } else if (discordMessage && discordMessage.isInteraction) {
            await discordMessage.reply({ content: `<@${userid}>\n${message}` });
        }
    }

    // Validate file before processing
    validateFile(filename, contentType, fileSize) {
        const extension = filename.toLowerCase().split('.').pop();
        const sizeInMB = fileSize / (1024 * 1024);

        // Check if file extension is supported
        let fileType = null;
        for (const [type, extensions] of Object.entries(FILE_PROCESSING_LIMITS.SUPPORTED_EXTENSIONS)) {
            if (extensions.includes(extension)) {
                fileType = type;
                break;
            }
        }

        if (!fileType) {
            const t = this.getAiT();
            return {
                valid: false,
                error: t('openai.file_unsupported_format', { extension })
            };
        }

        // Check file size limit
        const maxSize = FILE_PROCESSING_LIMITS.MAX_FILE_SIZE[fileType];
        if (sizeInMB > maxSize) {
            const t = this.getAiT();
            return {
                valid: false,
                error: t('openai.file_size_over_limit', {
                    max: maxSize,
                    current: sizeInMB.toFixed(2),
                    type: fileType
                })
            };
        }

        // Check memory usage (rough estimate)
        if (fileSize > FILE_PROCESSING_LIMITS.MAX_MEMORY_USAGE) {
            const t = this.getAiT();
            return {
                valid: false,
                error: t('openai.file_too_large_memory', {
                    max: (FILE_PROCESSING_LIMITS.MAX_MEMORY_USAGE / (1024 * 1024)).toFixed(0)
                })
            };
        }

        return {
            valid: true,
            fileType: fileType,
            sizeInMB: sizeInMB
        };
    }

    // Estimate character count from file metadata without downloading full content
    async estimateFileContentSize(attachment, fileType, userVipLevel) {
        const limit = TRANSLATE_LIMIT_PERSONAL[userVipLevel];
        const sizeInMB = attachment.size / (1024 * 1024);

        // Conservative character estimates based on file type and compression
        const estimates = {
            PDF: {
                // PDFs can be text-heavy or image-heavy, estimate conservatively
                charsPerMB: 50_000, // Conservative estimate: ~50k chars per MB
                compressionRatio: 0.1 // PDFs can be highly compressed
            },
            DOCX: {
                // DOCX files are typically text-heavy
                charsPerMB: 200_000, // ~200k chars per MB
                compressionRatio: 0.3
            },
            IMAGE: {
                // OCR typically produces much less text than image size suggests
                charsPerMB: 5000, // Very conservative for OCR text
                compressionRatio: 0.05
            },
            TEXT: {
                // Text files are uncompressed, but may have encoding overhead
                charsPerMB: 1_000_000, // ~1M chars per MB for plain text
                compressionRatio: 0.8
            }
        };

        const estimate = estimates[fileType];
        if (!estimate) {
            return {
                canProcess: false,
                estimatedChars: 0,
                reason: this.getAiT()('openai.file_type_unknown_estimate', { type: fileType })
            };
        }

        // Calculate estimated character count with conservative multiplier
        const estimatedChars = Math.floor(sizeInMB * estimate.charsPerMB * estimate.compressionRatio);

        // Check if estimated size exceeds VIP limit (with 20% buffer for safety)
        const bufferLimit = Math.floor(limit * 0.8);
        const canProcess = estimatedChars <= bufferLimit;

        return {
            canProcess,
            estimatedChars,
            limit: limit, // Return actual limit, not buffer limit
            reason: canProcess ? null : this.getAiT()('openai.file_estimated_over_limit', {
                estimated: estimatedChars.toLocaleString(),
                limit: limit.toLocaleString(),
                levelLabel: this.getPatreonLevelLabel(userVipLevel)
            })
        };
    }

    // Early validation of attachments before any processing
    async validateAttachmentsEarly(attachments, userVipLevel) {
        if (!attachments || attachments.length === 0) {
            return { valid: true, totalEstimatedChars: 0 };
        }

        const limit = TRANSLATE_LIMIT_PERSONAL[userVipLevel];
        let totalEstimatedChars = 0;
        const validationResults = [];

        for (const attachment of attachments) {
            const filename = attachment.name || 'unknown';
            const fileSize = attachment.size || 0;

            // Basic file validation first
            const basicValidation = this.validateFile(filename, attachment.contentType, fileSize);
            if (!basicValidation.valid) {
                return {
                    valid: false,
                    error: basicValidation.error,
                    totalEstimatedChars: 0
                };
            }

            // Estimate content size
            const estimate = await this.estimateFileContentSize(attachment, basicValidation.fileType, userVipLevel);
            totalEstimatedChars += estimate.estimatedChars;

            validationResults.push({
                filename,
                fileType: basicValidation.fileType,
                sizeInMB: basicValidation.sizeInMB,
                estimatedChars: estimate.estimatedChars,
                canProcess: estimate.canProcess
            });

            // Stop if any file exceeds limits individually
            if (!estimate.canProcess) {
                return {
                    valid: false,
                    error: `${filename}\n${estimate.reason}`,
                    totalEstimatedChars,
                    validationResults
                };
            }

            // Check cumulative total against actual VIP limit
            if (totalEstimatedChars > limit) {
                return {
                    valid: false,
                    error: this.getAiT()('openai.attachments_total_over_limit', {
                        total: totalEstimatedChars.toLocaleString(),
                        limit: limit.toLocaleString(),
                        levelLabel: this.getPatreonLevelLabel(userVipLevel)
                    }),
                    totalEstimatedChars,
                    validationResults
                };
            }
        }

        return {
            valid: true,
            totalEstimatedChars,
            validationResults
        };
    }

    // Process large files in chunks to avoid memory issues
    async processFileInChunks(attachment, fileType, chunkSize = 1024 * 1024, maxChunks = 10) {
        try {
            debugLog(`[CHUNK_PROCESS] Starting chunked processing for ${attachment.name} (${fileType})`);

            const response = await fetchDiscordAttachment(attachment.url);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const totalSize = attachment.size;

            // For small files, process normally
            if (totalSize <= chunkSize) {
                const buffer = await response.buffer();
                return await this.processAttachmentFile(buffer, attachment.name, attachment.contentType);
            }

            // For large files, process in chunks
            let processedText = '';
            let chunksProcessed = 0;
            let bytesProcessed = 0;

            // Create a readable stream from the response
            const reader = response.body.getReader();
            const chunks = [];

            try {
                while (chunksProcessed < maxChunks) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    chunks.push(value);
                    bytesProcessed += value.length;
                    chunksProcessed++;

                    // If we have enough chunks or reached reasonable size, process them
                    if (chunks.length >= 3 || bytesProcessed >= chunkSize * 2) {
                        const combinedBuffer = Buffer.concat(chunks);

                        try {
                            let chunkText = '';
                            switch (fileType) {
                                case 'PDF': {
                                    chunkText = await this.processPdfFile(combinedBuffer, `${attachment.name}_chunk_${chunksProcessed}`, null, null);

                                    break;
                                }
                                case 'DOCX': {
                                    chunkText = await this.processDocxFile(combinedBuffer, `${attachment.name}_chunk_${chunksProcessed}`);

                                    break;
                                }
                                case 'IMAGE': {
                                    chunkText = await this.processImageFile(combinedBuffer, `${attachment.name}_chunk_${chunksProcessed}`, null, null);

                                    break;
                                }
                                case 'TEXT': {
                                    // Use optimized text processing for better memory management
                                    chunkText = combinedBuffer.toString('utf8');

                                    break;
                                }
                                // No default
                            }

                            if (chunkText && chunkText.trim().length > 0) {
                                processedText += this.getAiT()('openai.chunk_segment_label', {
                                    n: chunksProcessed,
                                    text: chunkText
                                });
                            }

                            // Clear chunks to free memory
                            chunks.length = 0;

                            // Safety check - if we're getting too much text, stop processing
                            if (processedText.length > 500_000) { // 500k chars limit per file
                                console.warn(`[CHUNK_PROCESS] Stopping processing of ${attachment.name} - too much content generated`);
                                break;
                            }
                        } catch (error) {
                            console.error(`[CHUNK_PROCESS] Error processing chunk ${chunksProcessed} of ${attachment.name}:`, error);
                            // Continue with next chunk rather than failing completely
                        }
                    }

                    // Safety check for total bytes
                    if (bytesProcessed >= totalSize * 0.8) { // Process up to 80% of file
                        debugLog(`[CHUNK_PROCESS] Processed 80% of ${attachment.name}, stopping to prevent memory issues`);
                        break;
                    }
                }
            } finally {
                reader.releaseLock();
            }

            if (!processedText || processedText.trim().length === 0) {
                throw new Error(this.getAiT()('openai.file_no_text_extracted'));
            }

            debugLog(`[CHUNK_PROCESS] Completed chunked processing for ${attachment.name}, extracted ${processedText.length} characters`);
            return processedText.trim();

        } catch (error) {
            console.error(`[CHUNK_PROCESS] Error in chunked processing of ${attachment.name}:`, error);
            throw error;
        }
    }

    /**
     * Specialized processing for large text files to prevent memory blocking
     * Downloads and processes text in chunks to avoid freezing the event loop
     */
    async processLargeTextFile(attachment, userid = null, chunkSize = TEXT_PROCESSING_CONSTANTS.CHUNK_SIZE) {
        try {
            // Determine max characters based on user's VIP level
            let maxChars = TRANSLATE_LIMIT_PERSONAL[0]; // Default for non-VIP users
            if (userid) {
                const lv = await VIP.viplevelCheckUser(userid, this._vipPlatform);
                maxChars = TRANSLATE_LIMIT_PERSONAL[lv] || TRANSLATE_LIMIT_PERSONAL[0];
            }

            debugLog(`[TEXT_PROCESS] Starting optimized text processing for ${attachment.name} (max: ${maxChars.toLocaleString()} chars, VIP level: ${userid ? 'checked' : 'none'})`);

            // Download the full file first (but we'll process it in chunks)
            // Use streaming approach to avoid loading entire file into memory
            const https = require('https');
            const http = require('http');
            const url = new URL(attachment.url);

            let processedText = '';
            let totalChars = 0;
            let chunksProcessed = 0;

            // Stream the file content instead of loading it all at once
            const streamText = new Promise((resolve, reject) => {
                const client = url.protocol === 'https:' ? https : http;

                const request = client.get(url, (response) => {
                    if (response.statusCode !== 200) {
                        reject(new Error(`HTTP ${response.statusCode}: ${response.statusMessage}`));
                        return;
                    }

                    let buffer = '';
                    let isDone = false;

                    const processBuffer = () => {
                        if (isDone || totalChars >= maxChars) return;

                        // Safety check: prevent buffer from growing too large
                        if (buffer.length > chunkSize * 20) {
                            console.warn(`[TEXT_PROCESS] Buffer too large (${buffer.length}), truncating`);
                            buffer = buffer.slice(0, Math.max(0, chunkSize * 10));
                        }

                        // Process only a limited number of chunks per call to maintain responsiveness
                        let chunksInThisCall = 0;
                        const maxChunksPerCall = TEXT_PROCESSING_CONSTANTS.YIELD_INTERVAL * 2;

                        while (buffer.length > 0 && totalChars < maxChars && !isDone && chunksInThisCall < maxChunksPerCall) {
                            const chunkSizeToProcess = Math.min(chunkSize, buffer.length);
                            const chunkText = buffer.slice(0, Math.max(0, chunkSizeToProcess));
                            const chunkChars = chunkText.length;

                            // Check if adding this chunk would exceed our limit
                            if (totalChars + chunkChars > maxChars) {
                                const remainingChars = maxChars - totalChars;
                                const partialText = chunkText.slice(0, Math.max(0, remainingChars));
                                processedText += partialText;
                                totalChars += remainingChars;
                                debugLog(`[TEXT_PROCESS] Reached character limit (${maxChars.toLocaleString()}), stopping`);
                                isDone = true;
                                break;
                            } else {
                                processedText += chunkText;
                                totalChars += chunkChars;
                                buffer = buffer.slice(Math.max(0, chunkSizeToProcess));
                                chunksProcessed++;
                                chunksInThisCall++;

                                // Progress logging
                                if (chunksProcessed % TEXT_PROCESSING_CONSTANTS.PROGRESS_LOG_INTERVAL === 0) {
                                    debugLog(`[TEXT_PROCESS] Processed ${chunksProcessed} chunks, ${totalChars.toLocaleString()} characters from ${attachment.name}`);
                                }
                            }

                            // Yield control after processing a few chunks
                            if (chunksInThisCall >= TEXT_PROCESSING_CONSTANTS.YIELD_INTERVAL) {
                                setImmediate(processBuffer);
                                return;
                            }
                        }

                        // Continue processing if there's more buffer and we're not done
                        if (buffer.length > chunkSize && !isDone && totalChars < maxChars) {
                            setImmediate(processBuffer);
                        }
                    };

                    response.on('data', (chunk) => {
                        if (isDone) return;

                        buffer += chunk.toString('utf8');

                        // Process buffer more aggressively to maintain responsiveness
                        if (buffer.length > chunkSize) {
                            processBuffer();
                        }
                    });

                    response.on('end', () => {
                        if (!isDone) {
                            // Process remaining buffer
                            processBuffer();
                        }
                        resolve();
                    });

                    response.on('error', (error) => {
                        reject(error);
                    });
                });

                request.on('error', (error) => {
                    reject(error);
                });
            });

            await streamText;

            if (!processedText || processedText.trim().length === 0) {
                throw new Error(this.getAiT()('openai.file_no_text_extracted'));
            }

            debugLog(`[TEXT_PROCESS] Completed optimized text processing for ${attachment.name}, extracted ${totalChars.toLocaleString()} characters`);

            // Add a note about truncation for very large files
            if (totalChars >= maxChars) {
                processedText = this.getAiT()('openai.file_truncated_note', {
                    max: maxChars.toLocaleString()
                }) + processedText;
            }

            return processedText.trim();

        } catch (error) {
            console.error(`[TEXT_PROCESS] Error in optimized text processing of ${attachment.name}:`, error);
            throw error;
        }
    }

    // Enhanced error response generator
    generateFileProcessingError(error, filename, fileType) {
        const t = this.getAiT();
        const errorMessage = error.message || error.toString();

        // Check for specific error types
        if (errorMessage.includes('encrypted') || errorMessage.includes('password')) {
            return t('openai.file_encrypted', { filename });
        }

        if (errorMessage.includes('corrupt') || errorMessage.includes('invalid')) {
            return t('openai.file_corrupt', { filename });
        }

        if (errorMessage.includes('timeout') || errorMessage.includes('time out')) {
            return t('openai.file_timeout', {
                filename,
                seconds: FILE_PROCESSING_LIMITS.MAX_PROCESSING_TIME[fileType]
            });
        }

        if (errorMessage.includes('memory') || errorMessage.includes('out of memory')) {
            return t('openai.file_memory', { filename });
        }

        if (errorMessage.includes('no text') || errorMessage.includes('empty')) {
            return t('openai.file_no_text', { filename });
        }

        // Generic error response
        return t('openai.file_processing_failed', { filename, error: errorMessage });
    }

    // Process PDF files and extract text with timeout and OCR fallback
    async processPdfFile(buffer, filename = 'document.pdf', discordMessage = null, userid = null) {
        try {
            // debugLog(`[PDF_PROCESS] Starting PDF processing for ${filename}`);

            // Try to load pdf-parse at runtime; if unavailable, fall back to OCR path
            const pdfParseFn = loadPdfParseSafely();
            if (!pdfParseFn) {
                console.warn(`[PDF_PROCESS] pdf-parse not available; falling back to OCR for ${filename}`);
                if (discordMessage && userid) {
                    await this.sendProgressMessage(discordMessage, userid,
                        this.getAiT()('openai.progress_pdf_parser_fallback', { filename }));
                }
                return await this.processPdfWithOcr(buffer, filename, discordMessage, userid);
            }

            // Create timeout promise
            const timeoutPromise = new Promise((_, reject) => {
                setTimeout(() => {
                    reject(new Error('timeout'));
                }, FILE_PROCESSING_LIMITS.MAX_PROCESSING_TIME.PDF * 1000);
            });

            // Create processing promise
            const processPromise = pdfParseFn(buffer);

            // Race between processing and timeout
            const data = await Promise.race([processPromise, timeoutPromise]);


            // Check if extracted text is too short (likely a scanned PDF)
            if (!data.text || data.text.trim().length < 10) {
                console.warn(`[PDF_PROCESS] PDF appears to be scanned/image-based, attempting OCR fallback for ${filename}`);

                if (discordMessage && userid) {
                    await this.sendProgressMessage(discordMessage, userid,
                        this.getAiT()('openai.progress_pdf_scanned', { filename }));
                }

                // Convert PDF pages to images and then use OCR
                return await this.processPdfWithOcr(buffer, filename, discordMessage, userid);
            }

            //debugLog(`[PDF_PROCESS] PDF text extraction successful for ${filename}`);
            return data.text.trim();
        } catch (error) {
            console.error('[PDF_PROCESS] Error processing PDF:', error);
            throw error;
        }
    }

    // Process PDF with OCR by converting pages to images first
    async processPdfWithOcr(buffer, filename = 'document.pdf', discordMessage = null, userid = null) {
        try {
            //debugLog(`[PDF_OCR_PROCESS] Starting PDF to image conversion for ${filename}`);

            const pdfToPng = loadPdfToPngSafely();
            if (!pdfToPng) {
                console.warn(`[PDF_OCR_PROCESS] pdf-to-png-converter not available for ${filename}`);
                throw new Error('no text');
            }

            // Create timeout promise for PDF to image conversion
            const timeoutPromise = new Promise((_, reject) => {
                setTimeout(() => {
                    reject(new Error('timeout'));
                }, FILE_PROCESSING_LIMITS.MAX_PROCESSING_TIME.PDF * 1000);
            });

            // Convert PDF to PNG images using pdf-to-png-converter
            // This provides better quality images compared to pdf-parse
            const convertPromise = pdfToPng(buffer, {
                disableFontFace: false, // Enable font rendering for better quality
                useSystemFonts: false, // Don't use system fonts to avoid inconsistencies
                viewportScale: 2, // 2x scale for better OCR quality
                verbosityLevel: 0 // Suppress logs
            });

            const pngPages = await Promise.race([
                imagePool.run(() => convertPromise),
                timeoutPromise
            ]);

            //debugLog(`[PDF_OCR_PROCESS] PDF converted to ${pngPages.length} PNG images for ${filename}`);

            if (!pngPages || pngPages.length === 0) {
                throw new Error('no text');
            }

            // Process each page with OCR
            const allTexts = [];
            for (let i = 0; i < pngPages.length; i++) {
                const pageData = pngPages[i];
                const pageNumber = pageData.pageNumber;

                //debugLog(`[PDF_OCR_PROCESS] Processing page ${pageNumber}/${pngPages.length} for ${filename}`);
                //debugLog(`[PDF_OCR_PROCESS] Page ${pageNumber} dimensions: ${pageData.width}x${pageData.height}`);

                if (discordMessage && userid) {
                    await this.sendProgressMessage(discordMessage, userid,
                        this.getAiT()('openai.progress_pdf_ocr_page', {
                            filename,
                            page: pageNumber,
                            total: pngPages.length
                        }));
                }

                try {
                    // Process the page image with OCR using the PNG buffer
                    const pageText = await this.processImageBufferWithOcr(pageData.content, `${filename}_page_${pageNumber}`, discordMessage, userid);
                    if (pageText && pageText.trim().length > 0) {
                        allTexts.push(this.getAiT()('openai.progress_pdf_ocr_page_header', {
                            page: pageNumber,
                            text: pageText
                        }));
                    }
                } catch (error) {
                    console.error(`[PDF_OCR_PROCESS] Error processing page ${pageNumber}:`, error);
                    allTexts.push(this.getAiT()('openai.progress_pdf_ocr_page_failed', {
                        page: pageNumber,
                        error: error.message
                    }));
                }
            }

            if (allTexts.length === 0) {
                throw new Error('no text');
            }

            const combinedText = allTexts.join('\n\n');
            //debugLog(`[PDF_OCR_PROCESS] PDF OCR completed for ${filename}, extracted ${combinedText.length} characters`);

            // Send completion message
            if (discordMessage && userid) {
                await this.sendProgressMessage(discordMessage, userid,
                    this.getAiT()('openai.progress_pdf_ocr_done', {
                        filename,
                        pages: pngPages.length,
                        length: combinedText.length
                    }));
            }

            return combinedText;
        } catch (error) {
            console.error('[PDF_OCR_PROCESS] Error processing PDF with OCR:', error);
            throw error;
        }
    }

    // Process image buffer with OCR (separate from file processing)
    async processImageBufferWithOcr(imageBuffer, filename = 'image', discordMessage = null, userid = null) {
        try {
            //debugLog(`[OCR_BUFFER_PROCESS] Starting OCR for ${filename}`);

            // Create timeout promise
            const timeoutPromise = new Promise((_, reject) => {
                setTimeout(() => {
                    reject(new Error('timeout'));
                }, FILE_PROCESSING_LIMITS.MAX_PROCESSING_TIME.IMAGE * 1000);
            });

            let lastProgressUpdate = 0;

            // Create OCR promise
            const ocrPromise = imagePool.run(() => Tesseract.recognize(
                imageBuffer,
                'chi_tra+eng', // Traditional Chinese + English
                {
                    logger: m => {
                        if (m.status === 'recognizing text') {
                            const progress = Math.round(m.progress * 100);
                            //debugLog(`[OCR_BUFFER_PROCESS] Progress: ${progress}%`);

                            // Send progress updates every 25%
                            if (discordMessage && userid && progress >= lastProgressUpdate + 25) {
                                lastProgressUpdate = progress;
                                this.sendProgressMessage(discordMessage, userid,
                                    this.getAiT()('openai.progress_ocr_percent', { filename, percent: progress })).catch(console.error);
                            }
                        }
                    }
                }
            ));

            // Race between OCR and timeout
            const { data: { text } } = await Promise.race([ocrPromise, timeoutPromise]);

            if (!text || text.trim().length === 0) {
                throw new Error('no text');
            }

            //debugLog(`[OCR_BUFFER_PROCESS] OCR completed for ${filename}`);
            return text.trim();
        } catch (error) {
            console.error('[OCR_BUFFER_PROCESS] Error processing image buffer:', error);
            throw error;
        }
    }

    // Process DOCX files and extract text with timeout
    // eslint-disable-next-line no-unused-vars
    async processDocxFile(buffer, filename = 'document.docx') {
        try {
            //debugLog(`[DOCX_PROCESS] Starting DOCX processing for ${filename}`);

            // Create timeout promise
            const timeoutPromise = new Promise((_, reject) => {
                setTimeout(() => {
                    reject(new Error('timeout'));
                }, FILE_PROCESSING_LIMITS.MAX_PROCESSING_TIME.DOCX * 1000);
            });

            // Create processing promise
            const processPromise = mammoth.extractRawText({ buffer });

            // Race between processing and timeout
            const result = await Promise.race([processPromise, timeoutPromise]);

            if (!result.value || result.value.trim().length === 0) {
                throw new Error('no text');
            }

            //debugLog(`[DOCX_PROCESS] DOCX processing completed for ${filename}`);
            return result.value.trim();
        } catch (error) {
            console.error('[DOCX_PROCESS] Error processing DOCX:', error);
            throw error;
        }
    }

    // Process image files using OCR with timeout and progress updates
    async processImageFile(buffer, filename = 'image', discordMessage = null, userid = null) {
        try {
            //debugLog(`[OCR_PROCESS] Starting OCR for ${filename}`);

            // Send initial OCR start message
            if (discordMessage && userid) {
                await this.sendProgressMessage(discordMessage, userid,
                    this.getAiT()('openai.progress_ocr_image_start', { filename }));
            }

            // Use the shared OCR processing method
            const text = await this.processImageBufferWithOcr(buffer, filename, discordMessage, userid);

            // Send completion message
            if (discordMessage && userid) {
                await this.sendProgressMessage(discordMessage, userid,
                    this.getAiT()('openai.progress_ocr_image_done', { filename, length: text.length }));
            }

            return text;
        } catch (error) {
            console.error('[OCR_PROCESS] Error processing image:', error);
            throw error;
        }
    }

    // Determine file type and process accordingly with validation
    async processAttachmentFile(buffer, filename, contentType, discordMessage = null, userid = null) {
        const extension = filename.toLowerCase().split('.').pop();
        const fileSize = buffer.length;

        // Validate file before processing
        const validation = this.validateFile(filename, contentType, fileSize);
        if (!validation.valid) {
            throw new Error(validation.error);
        }

        const fileType = validation.fileType;

        try {
            // PDF files
            if (fileType === 'PDF') {
                return await this.processPdfFile(buffer, filename, discordMessage, userid);
            }

            // DOCX files
            if (fileType === 'DOCX') {
                return await this.processDocxFile(buffer, filename);
            }

            // Image files
            if (fileType === 'IMAGE') {
                return await this.processImageFile(buffer, filename, discordMessage, userid);
            }

            // Text files (fallback to original behavior)
            if (fileType === 'TEXT') {
                return buffer.toString('utf8');
            }

            throw new Error(this.getAiT()('openai.unsupported_format', { format: extension || contentType }));
        } catch (error) {
            // Generate enhanced error message
            const enhancedError = this.generateFileProcessingError(error, filename, fileType);
            throw new Error(enhancedError);
        }
    }

    // Sanitize mixed AI outputs to extract a valid JSON string (array or object)
    sanitizeJsonContent(mixedText) {
        if (!mixedText || typeof mixedText !== 'string') return mixedText;
        let text = this.removeThinkingTags(mixedText).trim();

        // Prefer content inside the first triple-backtick block (``` or ```json)
        const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenceMatch && fenceMatch[1]) {
            text = fenceMatch[1].trim();
        }

        // Remove trailing commas before closing braces/brackets
        text = text.replaceAll(/,\s*([}\]])/g, '$1');

        // Always try to extract the first balanced JSON object/array segment
        const startBrace = text.indexOf('{');
        const startBracket = text.indexOf('[');
        const startIdx = (startBrace === -1) ? startBracket : (startBracket === -1 ? startBrace : Math.min(startBrace, startBracket));
        if (startIdx !== -1) {
            const candidate = text.slice(startIdx);
            const extracted = this.extractFirstJsonSegment(candidate);
            if (extracted) return extracted.trim();
        }
        return text;
    }

    // Extract the first balanced JSON object/array substring from input
    extractFirstJsonSegment(text) {
        let bracketStack = [];
        let inString = false;
        let escape = false;
        let start = -1;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inString) {
                if (escape) {
                    escape = false;
                } else if (ch === '\\') {
                    escape = true;
                } else if (ch === '"') {
                    inString = false;
                }
                continue;
            }
            if (ch === '"') {
                inString = true;
                continue;
            }
            if (ch === '{' || ch === '[') {
                if (start === -1) start = i;
                bracketStack.push(ch);
            } else if (ch === '}' || ch === ']') {
                if (bracketStack.length === 0) continue;
                const open = bracketStack.at(-1);
                if ((open === '{' && ch === '}') || (open === '[' && ch === ']')) {
                    bracketStack.pop();
                    if (bracketStack.length === 0 && start !== -1) {
                        return text.slice(start, i + 1);
                    }
                }
            }
        }
        return null;
    }

    // Generate glossary entries from a text sample using the current AI model
    async generateGlossaryFromText(textSample, mode, modelTier = 'LOW') {
        debugLog(`[GLOSSARY_DEBUG] generateGlossaryFromText called with textSample length: ${textSample?.length || 0}, modelTier: ${modelTier}`);

        try {
            const currentModel = this.getCurrentModelForTranslation(modelTier);
            debugLog(`[GLOSSARY_DEBUG] Selected model for glossary:`, currentModel ? `${currentModel.name} (${currentModel.token} tokens)` : 'NONE');
            if (!currentModel) {
                console.error(`[GLOSSARY] No valid model found for tier ${modelTier} with TOKEN >= 10000`);
                return {};
            }
            const modelName = currentModel.name || mode.name;
            debugLog(`[GLOSSARY_DEBUG] Using model: ${modelName} for API call`);

            const systemInstruction = `你是一位專業的術語學家，請從給定文本中抽取專有名詞與關鍵術語，並以 JSON 陣列輸出，每個元素包含 original 與 translation（正體中文）。只輸出 JSON，勿加解說。`;
            const userContent = `文本：\n---\n${textSample}\n---\n請輸出格式：[ {"original": "...", "translation": "..."}, ... ]`;

            debugLog(`[GLOSSARY_DEBUG] Sending API request to ${modelName}...`);
            const apiStartTime = Date.now();

            const glossaryPayload = {
                model: modelName,
                temperature: 0.2,
                messages: [
                    { role: 'system', content: systemInstruction },
                    { role: 'user', content: userContent }
                ]
            };
            this.applyOpenRouterRequestExtras(glossaryPayload, {
                currentModelName: modelName,
                modelTier,
                minToken: 10_000
            });
            let response = await this.openai.chat.completions.create(glossaryPayload)

            const apiDuration = Date.now() - apiStartTime;
            debugLog(`[GLOSSARY_DEBUG] API call completed in ${apiDuration}ms`);

            this.retryManager.resetCounters();

            debugLog(`[GLOSSARY_DEBUG] Processing API response, status: ${response.status}`);
            let jsonText = this.extractGlossaryJsonText(this.extractChatCompletionText(response));
            debugLog(`[GLOSSARY_DEBUG] Using extracted chat completion text`);

            debugLog(`[GLOSSARY_DEBUG] Raw JSON text length: ${jsonText?.length || 0}`);
            debugLog(`[GLOSSARY_DEBUG] Raw JSON text preview: ${jsonText?.slice(0, 200)}...`);

            // Cleanup and safely parse JSON
            if (typeof jsonText === 'string') {
                jsonText = this.sanitizeJsonContent(jsonText);
                debugLog(`[GLOSSARY_DEBUG] After sanitization, length: ${jsonText.length}`);
            }
            try {
                debugLog(`[GLOSSARY_DEBUG] Attempting to parse JSON...`);
                const glossaryArray = JSON.parse(jsonText);
                debugLog(`[GLOSSARY_DEBUG] JSON parsed successfully, array length: ${Array.isArray(glossaryArray) ? glossaryArray.length : 'not array'}`);

                const glossary = {};
                let validItems = 0;
                for (const item of (Array.isArray(glossaryArray) ? glossaryArray : [])) {
                    if (item && item.original && item.translation) {
                        glossary[item.original] = item.translation;
                        validItems++;
                    }
                }
                debugLog(`[GLOSSARY_DEBUG] Valid glossary items: ${validItems}/${glossaryArray.length}`);
                debugLog(`[GLOSSARY_DEBUG] Generated glossary keys: [${Object.keys(glossary).slice(0, 10).join(', ')}]`);
                return glossary;
            } catch (error) {
                console.warn('[GLOSSARY_DEBUG] Failed to parse JSON glossary. Returning empty glossary.', {
                    error: error?.message || error,
                    jsonText: jsonText?.slice(0, 500)
                });
                return {};
            }
        } catch (error) {
            console.error('[GLOSSARY_DEBUG] Exception in generateGlossaryFromText:', {
                error: error?.message || error,
                modelTier,
                textSampleLength: textSample?.length || 0,
                stack: error?.stack
            });

            // Do not retry on local JSON parsing/formatting issues
            if (error instanceof SyntaxError) {
                console.warn('[GLOSSARY_DEBUG] SyntaxError during glossary generation. Returning empty glossary.');
                return {};
            }
            debugLog('[GLOSSARY_DEBUG] Retrying API call due to error...');
            return await this.handleApiError(error, this.generateGlossaryFromText, modelTier, true, textSample, mode, modelTier);
        }
    }

    // Build an aggregated glossary from selected chunks when chunk count is large
    async buildAutoGlossaryFromChunks(chunks, mode, modelTier = 'LOW', discordMessage = null, userid = null) {
        debugLog(`[GLOSSARY_DEBUG] Starting buildAutoGlossaryFromChunks with ${chunks.length} chunks, modelTier: ${modelTier}`);

        if (!Array.isArray(chunks) || chunks.length === 0) {
            debugLog(`[GLOSSARY_DEBUG] No chunks to process, returning empty glossary`);
            return {};
        }

        const total = chunks.length;
        const totalChars = chunks.reduce((sum, chunk) => sum + (chunk?.length || 0), 0);
        debugLog(`[GLOSSARY_DEBUG] Total chunks: ${total}, total characters: ${totalChars}`);

        const selectedIndices = new Set();

        debugLog(`[GLOSSARY_DEBUG] Determining sampling strategy for ${totalChars} characters`);

        // Adaptive sampling based on file size with reasonable maximum samples
        let maxSamples;
        if (totalChars > GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.EXTREMELY_LARGE) {
            debugLog(`[GLOSSARY_DEBUG] Using EXTREMELY_LARGE strategy (${totalChars} > ${GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.EXTREMELY_LARGE})`);
            // For extremely large files (>5M chars), use minimal sampling
            maxSamples = GLOSSARY_GENERATION_LIMITS.MAX_SAMPLES.EXTREMELY_LARGE;
            if (total >= 1) selectedIndices.add(0); // First chunk
            if (total >= 2) selectedIndices.add(1); // Second chunk
            if (total >= 3) selectedIndices.add(total - 1); // Last chunk
        } else if (totalChars > GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.VERY_LARGE) {
            debugLog(`[GLOSSARY_DEBUG] Using VERY_LARGE strategy (${totalChars} > ${GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.VERY_LARGE})`);
            // For very large files (2-5M chars), use limited sampling
            maxSamples = GLOSSARY_GENERATION_LIMITS.MAX_SAMPLES.VERY_LARGE;
            if (total >= 1) selectedIndices.add(0);
            if (total >= 2) selectedIndices.add(1);
            // Last two
            for (let i = Math.max(0, total - 2); i < total; i++) selectedIndices.add(i);
            // Every multiple of interval: 10,20,30... -> 0-based 9,19,29...
            for (let i = GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.EXTREMELY_LARGE - 1; i < total; i += GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.EXTREMELY_LARGE) selectedIndices.add(i);
        } else if (totalChars > GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.LARGE) {
            debugLog(`[GLOSSARY_DEBUG] Using LARGE strategy (${totalChars} > ${GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.LARGE})`);
            // For large files (1-2M chars), use moderate sampling
            maxSamples = GLOSSARY_GENERATION_LIMITS.MAX_SAMPLES.LARGE;
            // First and second
            if (total >= 1) selectedIndices.add(0);
            if (total >= 2) selectedIndices.add(1);
            // Last three
            for (let i = Math.max(0, total - 3); i < total; i++) selectedIndices.add(i);
            // Every multiple of interval: 6,12,18... -> 0-based 5,11,17...
            for (let i = GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.VERY_LARGE - 1; i < total; i += GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.VERY_LARGE) selectedIndices.add(i);
        } else if (totalChars > GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.MEDIUM_LARGE) {
            debugLog(`[GLOSSARY_DEBUG] Using MEDIUM_LARGE strategy (${totalChars} > ${GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.MEDIUM_LARGE})`);
            // For medium-large files, use standard sampling
            maxSamples = GLOSSARY_GENERATION_LIMITS.MAX_SAMPLES.MEDIUM_LARGE;
            // First and second
            if (total >= 1) selectedIndices.add(0);
            if (total >= 2) selectedIndices.add(1);
            // Last three
            for (let i = Math.max(0, total - 3); i < total; i++) selectedIndices.add(i);
            // Every multiple of interval: 4,8,12... -> 0-based 3,7,11...
            for (let i = GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.MEDIUM_LARGE - 1; i < total; i += GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.MEDIUM_LARGE) selectedIndices.add(i);
        } else {
            debugLog(`[GLOSSARY_DEBUG] Using SMALL strategy (${totalChars} <= ${GLOSSARY_GENERATION_LIMITS.SIZE_THRESHOLDS.MEDIUM_LARGE})`);
            // For smaller files, use original logic with maximum sample limit
            maxSamples = GLOSSARY_GENERATION_LIMITS.MAX_SAMPLES.SMALL;
            // First and second
            if (total >= 1) selectedIndices.add(0);
            if (total >= 2) selectedIndices.add(1);
            // Last three
            for (let i = Math.max(0, total - 3); i < total; i++) selectedIndices.add(i);
            // Every multiple of interval by human count: 3,6,9... -> 0-based 2,5,8...
            for (let i = GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.SMALL - 1; i < total; i += GLOSSARY_GENERATION_LIMITS.SAMPLING_INTERVALS.SMALL) selectedIndices.add(i);
        }

        const ordered = [...selectedIndices].sort((a, b) => a - b).slice(0, maxSamples);
        debugLog(`[GLOSSARY_DEBUG] Selected ${ordered.length} chunks out of ${total} for processing: [${ordered.join(', ')}]`);
        debugLog(`[GLOSSARY_DEBUG] Max samples allowed: ${maxSamples}`);

        const aggregated = {};
        debugLog(`[GLOSSARY_DEBUG] Starting to process ${ordered.length} chunks...`);

        for (const idx of ordered) {
            const chunkNumber = ordered.indexOf(idx) + 1;
            debugLog(`[GLOSSARY_DEBUG] Processing chunk ${chunkNumber}/${ordered.length} (index: ${idx}, length: ${chunks[idx]?.length || 0} chars)`);

            // Send progress message to Discord
            if (discordMessage && userid) {
                const progressMsg = this.getAiT()('openai.progress_glossary_chunk', {
                    current: chunkNumber,
                    total: ordered.length
                });
                await this.sendProgressMessage(discordMessage, userid, progressMsg);
            }

            const sample = chunks[idx];

            // 實現指數退避重試邏輯
            const maxRetries = 10;
            const baseDelay = 5; // 5秒基礎延遲
            let retryCount = 0;
            let chunkSuccess = false;
            let partial = {};

            while (retryCount <= maxRetries && !chunkSuccess) {
                try {
                    debugLog(`[GLOSSARY_DEBUG] Processing chunk ${idx} (attempt ${retryCount + 1}/${maxRetries + 1})`);
                    const startTime = Date.now();

                    partial = await this.generateGlossaryFromText(sample, mode, modelTier);
                    const duration = Date.now() - startTime;
                    const termCount = Object.keys(partial).length;

                    debugLog(`[GLOSSARY_DEBUG] Chunk ${idx} succeeded on attempt ${retryCount + 1}, generated ${termCount} terms in ${duration}ms`);
                    chunkSuccess = true;

                } catch (error) {
                    retryCount++;
                    console.error(`[GLOSSARY_DEBUG] Chunk ${idx} failed on attempt ${retryCount}/${maxRetries + 1}:`, error?.message || error);

                    if (retryCount > maxRetries) {
                        console.error(`[GLOSSARY_DEBUG] Chunk ${idx} failed permanently after ${maxRetries} retries - skipping this chunk`);
                        partial = {}; // 清空結果，繼續處理其他 chunks
                        break;
                    }

                    // 指數退避：5秒, 10秒, 20秒, 40秒, 80秒, 160秒, 320秒, 640秒, 1280秒, 2560秒
                    const delay = baseDelay * Math.pow(2, retryCount - 1);
                    debugLog(`[GLOSSARY_DEBUG] Retrying chunk ${idx} in ${delay} seconds...`);

                    // 發送重試進度消息給用戶
                    if (discordMessage && userid) {
                        const retryMsg = this.getAiT()('openai.progress_glossary_retry', {
                            current: chunkNumber,
                            retry: retryCount,
                            max: maxRetries
                        });
                        await this.sendProgressMessage(discordMessage, userid, retryMsg);
                    }

                    await this.waitSeconds(delay);
                }
            }

            // 如果成功，合併結果
            if (chunkSuccess && Object.keys(partial).length > 0) {
                Object.assign(aggregated, partial);
            }
        }

        const totalTerms = Object.keys(aggregated).length;
        debugLog(`[GLOSSARY_DEBUG] Glossary generation completed. Total terms: ${totalTerms}`);
        debugLog(`[GLOSSARY_DEBUG] Sample terms:`, Object.entries(aggregated).slice(0, 5).map(([k, v]) => `${k} -> ${v}`).join(', '));
        return aggregated;
    }
    async getText(str, mode, discordMessage, discordClient, userid = null, assetOptions = {}) {
        let text = [];
        let textLength = 0;
        // Prefetched serializable attachments (Gateway → Worker) — avoid live discordClient.
        const attachmentsMeta = assetOptions.attachmentsMeta || [];
        const replyAttachmentsMeta = assetOptions.replyAttachmentsMeta || [];
        if ((!discordMessage || !discordClient) && (attachmentsMeta.length > 0 || replyAttachmentsMeta.length > 0)) {
            const { fakeAttachmentCollection } = require('../modules/roll-worker/discord-prefetch');
            const merged = [...attachmentsMeta, ...replyAttachmentsMeta];
            discordMessage = {
                type: 0,
                attachments: fakeAttachmentCollection(merged),
            };
            // Skip reply-message fetch path; meta already merged into type 0.
            discordClient = null;
        }
        // Handle LOW tier with multiple models: use MIN token across models that will actually be used for translation (TOKEN >= 10000)
        let splitLength;
        if (mode.models && Array.isArray(mode.models) && mode.models.length > 0) {
            // Filter models that will actually be used for translation (TOKEN >= 10000)
            const validTranslateModels = mode.models.filter(model =>
                model.token && model.token >= 10_000
            );

            if (validTranslateModels.length > 0) {
                // Use MIN token across valid translation models only
                splitLength = validTranslateModels.reduce((min, m) => {
                    const t = Number.isFinite(m.token) ? m.token : min;
                    return Math.min(min, t);
                }, Number.POSITIVE_INFINITY);

                if (!Number.isFinite(splitLength)) {
                    splitLength = validTranslateModels[0].token || 4000;
                }
            } else {
                // Fallback to original logic if no valid models found
                splitLength = mode.models.reduce((min, m) => {
                    const t = Number.isFinite(m.token) ? m.token : min;
                    return Math.min(min, t);
                }, Number.POSITIVE_INFINITY);
                if (!Number.isFinite(splitLength)) {
                    splitLength = mode.models[0].token || 4000;
                }
            }
        } else {
            splitLength = mode.token || 4000;
        }
        str = str.replace(/^\s*\.ait\d?\s*/i, '');
        if (str.length > 0) {
            text.push(str);
            textLength += str.length;
        }

        // Early validation of attachments before processing
        if (userid) {
            const lv = await VIP.viplevelCheckUser(userid, this._vipPlatform);
            const limit = TRANSLATE_LIMIT_PERSONAL[lv];

            // Collect all attachments first
            const allAttachments = [];

            // Current message attachments
            if ((discordMessage?.type === 0 || discordMessage?.type === 2) && discordMessage?.attachments?.size > 0) {
                allAttachments.push(...discordMessage.attachments.values());
            }

            // Replied message attachments
            if (discordMessage?.type === 19) {
                const channel = await discordClient.channels.fetch(discordMessage.reference.channelId);
                const referenceMessage = await channel.messages.fetch(discordMessage.reference.messageId);
                if (referenceMessage?.attachments?.size > 0) {
                    allAttachments.push(...referenceMessage.attachments.values());
                }
            }

            // Early validation
            if (allAttachments.length > 0) {
                const earlyValidation = await this.validateAttachmentsEarly(allAttachments, lv);
                if (!earlyValidation.valid) {
                    throw new Error(earlyValidation.error);
                }

                // Reserve space for estimated attachment content
                textLength += earlyValidation.totalEstimatedChars;
                if (textLength > limit) {
                    throw new Error(this.getAiT()('openai.vip_estimated_over_limit', {
                        estimated: textLength.toLocaleString(),
                        levelLabel: this.getPatreonLevelLabel(lv),
                        limit: limit.toLocaleString()
                    }));
                }

                debugLog(`[EARLY_VALIDATION] Estimated total content: ${textLength} chars, VIP limit: ${limit} chars`);
            }
        }

        // Process attachments from current message with chunked processing
        if ((discordMessage?.type === 0 || discordMessage?.type === 2) && discordMessage?.attachments?.size > 0) {
            const attachments = [...discordMessage.attachments.values()];
            for (const attachment of attachments) {
                try {
                    const filename = attachment.name || 'unknown';
                    const fileSize = attachment.size || 0;
                    const sizeInMB = fileSize / (1024 * 1024);

                    // Determine file type
                    const extension = filename.toLowerCase().split('.').pop();
                    let fileType = null;
                    for (const [type, extensions] of Object.entries(FILE_PROCESSING_LIMITS.SUPPORTED_EXTENSIONS)) {
                        if (extensions.includes(extension)) {
                            fileType = type;
                            break;
                        }
                    }

                    let extractedText = '';

                    // Use specialized processing for large files (> 2MB)
                    if (sizeInMB > 2 && fileType) {
                        if (fileType === 'TEXT') {
                            // Use optimized text processing for large text files
                            debugLog(`[ATTACHMENT_PROCESS] Using optimized text processing for large text file: ${filename} (${sizeInMB.toFixed(2)}MB)`);
                            extractedText = await this.processLargeTextFile(attachment, userid);
                        } else {
                            // Use chunked processing for other file types
                            debugLog(`[ATTACHMENT_PROCESS] Using chunked processing for large file: ${filename} (${sizeInMB.toFixed(2)}MB)`);
                            extractedText = await this.processFileInChunks(attachment, fileType);
                        }
                    } else {
                        // Check if it's a text file (original behavior for small files)
                        if (attachment.contentType?.match(/text/i) || fileType === 'TEXT') {
                            const response = await fetchDiscordAttachment(attachment.url);
                            const data = await response.text();
                            extractedText = data;
                        } else if (fileType) {
                            // Process PDF, DOCX, and image files (original method for smaller files)
                            const response = await fetchDiscordAttachment(attachment.url);
                            const buffer = await response.buffer();
                            extractedText = await this.processAttachmentFile(buffer, filename, attachment.contentType, discordMessage, userid);
                        } else {
                            throw new Error(this.getAiT()('openai.unsupported_format', { format: extension }));
                        }
                    }

                    if (extractedText && extractedText.trim().length > 0) {
                        textLength += extractedText.length;
                        text.push(this.getAiT()('openai.file_from_document', { filename, text: extractedText }));

                        // Progressive limit check during processing
                        if (userid) {
                            const lv = await VIP.viplevelCheckUser(userid, this._vipPlatform);
                            const limit = TRANSLATE_LIMIT_PERSONAL[lv];
                            if (textLength > limit) {
                                throw new Error(this.getAiT()('openai.vip_file_over_limit', {
                                    current: textLength.toLocaleString(),
                                    levelLabel: this.getPatreonLevelLabel(lv),
                                    limit: limit.toLocaleString()
                                }));
                            }
                        }
                    }
                } catch (error) {
                    console.error(`[ATTACHMENT_PROCESS] Error processing ${attachment.name}:`, error);
                    // Use the enhanced error message from processAttachmentFile
                    text.push(this.getAiT()('openai.file_process_error_label', { filename: attachment.name, error: error.message }));
                }
            }
        }

        // Process attachments from replied message with chunked processing
        if (discordMessage?.type === 19) {
            const channel = await discordClient.channels.fetch(discordMessage.reference.channelId);
            const referenceMessage = await channel.messages.fetch(discordMessage.reference.messageId);
            const attachments = [...referenceMessage.attachments.values()];
            for (const attachment of attachments) {
                try {
                    const filename = attachment.name || 'unknown';
                    const fileSize = attachment.size || 0;
                    const sizeInMB = fileSize / (1024 * 1024);

                    // Determine file type
                    const extension = filename.toLowerCase().split('.').pop();
                    let fileType = null;
                    for (const [type, extensions] of Object.entries(FILE_PROCESSING_LIMITS.SUPPORTED_EXTENSIONS)) {
                        if (extensions.includes(extension)) {
                            fileType = type;
                            break;
                        }
                    }

                    let extractedText = '';

                    // Use specialized processing for large files (> 2MB)
                    if (sizeInMB > 2 && fileType) {
                        if (fileType === 'TEXT') {
                            // Use optimized text processing for large text files
                            debugLog(`[REPLY_ATTACHMENT_PROCESS] Using optimized text processing for large text file: ${filename} (${sizeInMB.toFixed(2)}MB)`);
                            extractedText = await this.processLargeTextFile(attachment, userid);
                        } else {
                            // Use chunked processing for other file types
                            debugLog(`[REPLY_ATTACHMENT_PROCESS] Using chunked processing for large file: ${filename} (${sizeInMB.toFixed(2)}MB)`);
                            extractedText = await this.processFileInChunks(attachment, fileType);
                        }
                    } else {
                        // Check if it's a text file (original behavior for small files)
                        if (attachment.contentType?.match(/text/i) || fileType === 'TEXT') {
                            const response = await fetchDiscordAttachment(attachment.url);
                            const data = await response.text();
                            extractedText = data;
                        } else if (fileType) {
                            // Process PDF, DOCX, and image files (original method for smaller files)
                            const response = await fetchDiscordAttachment(attachment.url);
                            const buffer = await response.buffer();
                            extractedText = await this.processAttachmentFile(buffer, filename, attachment.contentType, discordMessage, userid);
                        } else {
                            throw new Error(this.getAiT()('openai.unsupported_format', { format: extension }));
                        }
                    }

                    if (extractedText && extractedText.trim().length > 0) {
                        textLength += extractedText.length;
                        text.push(this.getAiT()('openai.file_from_reply', { filename, text: extractedText }));

                        // Progressive limit check during processing
                        if (userid) {
                            const lv = await VIP.viplevelCheckUser(userid, this._vipPlatform);
                            const limit = TRANSLATE_LIMIT_PERSONAL[lv];
                            if (textLength > limit) {
                                throw new Error(this.getAiT()('openai.vip_reply_file_over_limit', {
                                    current: textLength.toLocaleString(),
                                    levelLabel: this.getPatreonLevelLabel(lv),
                                    limit: limit.toLocaleString()
                                }));
                            }
                        }
                    }
                } catch (error) {
                    console.error(`[REPLY_ATTACHMENT_PROCESS] Error processing ${attachment.name}:`, error);
                    // Use the enhanced error message from processAttachmentFile
                    text.push(this.getAiT()('openai.file_reply_process_error', { filename: attachment.name, error: error.message }));
                }
            }
        }

        let result = this.splitTextByTokens(text.join('\n'), splitLength);
        return { translateScript: result, textLength };
    }
    async createFile(data) {
        try {
            const { getTempFilePath } = require('../modules/roll-worker/artifacts');
            const d = new Date();
            let time = d.getTime();
            let name = `translated_${time}.txt`;
            const filepath = getTempFilePath(name);
            await fs.writeFile(filepath, data, { encoding: 'utf8' });
            return filepath;
        } catch (error) {
            console.error(error);
        }
    }
    async translateChat(inputStr, mode, modelTier = 'LOW', previousContext = '', nextContext = '', glossary = null) {
        try {
            // Get the current model for translation (with TOKEN >= 10000 filter)
            const currentModel = this.getCurrentModelForTranslation(modelTier);
            if (!currentModel) {
                console.error(`[TRANSLATE_AI] No valid model found for tier ${modelTier} with TOKEN >= 10000`);
                return this.getAiT()('openai.model_not_found_translate', { tier: modelTier });
            }
            const modelName = currentModel.name || mode.name;

            const glossaryString = (glossary && Object.keys(glossary).length > 0)
                ? Object.entries(glossary).map(([o, t]) => `- "${o}" -> "${t}"`).join('\n')
                : 'N/A';

            const systemContent = TRANSLATION_SYSTEM_PROMPT.replace('<<GLOSSARY_PLACEHOLDER>>', glossaryString);

            const userContent = [
                '<PREVIOUS_CONTEXT lang="zh-Hant">',
                previousContext || 'N/A',
                '</PREVIOUS_CONTEXT>',
                '',
                '<NEXT_CONTEXT>',
                nextContext || 'N/A',
                '</NEXT_CONTEXT>',
                '',
                '<TEXT_TO_TRANSLATE>',
                inputStr,
                '</TEXT_TO_TRANSLATE>'
            ].join('\n');

            // Per-request timeout to avoid hangs
            const perRequestTimeoutMs = (RETRY_CONFIG.GENERAL.requestTimeoutSec || 45) * 1000;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), perRequestTimeoutMs);
            const translatePayload = {
                model: modelName,
                temperature: 0.2,
                messages: [
                    { role: 'system', content: systemContent },
                    { role: 'user', content: userContent }
                ],
                signal: controller.signal
            };
            this.applyOpenRouterRequestExtras(translatePayload, {
                currentModelName: modelName,
                modelTier,
                minToken: 10_000
            });
            let response = await this.openai.chat.completions.create(translatePayload)
            clearTimeout(timer);
            const cleanedContent = this.cleanTranslateOutput(this.extractChatCompletionText(response));

            // Debug logging for translation issues
            if (!cleanedContent || cleanedContent.trim().length === 0 || this.isUnusableAiResponse(cleanedContent)) {
                console.warn(`[TRANSLATE_CHAT] Empty or unusable response for model: ${modelName}`);
                console.warn(`[TRANSLATE_CHAT] Raw response:`, JSON.stringify(response, null, 2));

                // Check if this is a network error that should be retried
                const hasNetworkError = response?.choices?.[0]?.error?.message?.includes('Network connection lost');
                if (hasNetworkError || this.isUnusableAiResponse(cleanedContent)) {
                    debugLog(`[TRANSLATE_CHAT] Retryable empty/unusable response, throwing to trigger retry`);
                    throw new Error(hasNetworkError ? 'Network connection lost' : 'Unusable AI response');
                }

                // For other empty responses, return error message (will be retried by translateText)
                return this.getAiT()('openai.translate_empty_response', { model: modelName });
            }

            this.retryManager.resetCounters();
            return cleanedContent;
        } catch (error) {
            console.error(`[TRANSLATE_CHAT] Error in translateChat:`, error);
            return await this.handleApiError(error, this.translateChat, modelTier, true, inputStr, mode, modelTier, previousContext, nextContext, glossary);
        }
    }
    async translateText(inputScript, mode, modelTier = 'LOW', glossary = null, discordMessage = null, userid = null, showProgress = false) {
        let response = [];
        const totalChunks = inputScript.length;

        for (let index = 0; index < inputScript.length; index++) {
            // Add delay between requests to avoid rate limiting
            if (index > 0) {
                await this.retryManager.waitSeconds(this.retryManager.jitterDelay(RETRY_CONFIG.GENERAL.batchDelay));
            }

            const previousTranslatedContext = index > 0 ? response[index - 1] : '';
            const nextOriginalContext = (index + 1 < inputScript.length) ? inputScript[index + 1] : '';

            // Per-chunk retry windows: if we hit final rate-limit message or network errors, wait for cooldowns and try again
            const MAX_CHUNK_WINDOWS = 10; // up to 10 retry windows per chunk for rate limits and network errors
            let windowAttempt = 0;
            let result = '';
            while (true) {
                result = await this.translateChat(
                    inputScript[index],
                    mode,
                    modelTier,
                    previousTranslatedContext,
                    nextOriginalContext,
                    glossary
                );

                // If not a final rate-limit message or network error, accept the result
                const isRateLimitError = typeof result === 'string' && /API\s*請求頻率限制已達上限/.test(result);
                const isNetworkError = typeof result === 'string' && /Network connection lost|翻譯失敗：模型.*返回空內容/.test(result);
                const isOtherError = typeof result === 'string' && /無法找到有效的.*模型/.test(result);

                if (!isRateLimitError && !isNetworkError && !isOtherError) {
                    break;
                }

                windowAttempt++;
                if (windowAttempt >= MAX_CHUNK_WINDOWS) {
                    console.warn(`[TRANSLATE_CHUNK_RETRY] idx=${index} hit max retry windows (${MAX_CHUNK_WINDOWS}), giving up`);
                    // Return a user-friendly error message instead of technical error
                    result = this.getAiT()('openai.progress_chunk_failed_retry', {
                        index: index + 1,
                        retries: MAX_CHUNK_WINDOWS
                    });
                    break;
                }

                // Compute wait time based on error type
                let waitSec;
                if (isNetworkError) {
                    // For network errors, use shorter exponential backoff starting from 5 seconds
                    const baseDelay = 5;
                    const exponentialDelay = baseDelay * Math.pow(2, windowAttempt - 1);
                    waitSec = Math.min(exponentialDelay, 60); // Cap at 60 seconds for network errors
                    debugLog(`[TRANSLATE_CHUNK_RETRY] Network error retry ${windowAttempt}/${MAX_CHUNK_WINDOWS}, waiting ${waitSec}s`);
                } else {
                    // For rate limit errors, use the existing logic
                    waitSec = RETRY_CONFIG.GENERAL.keysetCycleDelay;
                    if (modelTier === 'LOW' && AI_CONFIG.MODELS.LOW?.models?.length) {
                        const minRemain = this.retryManager.minCooldownRemaining(AI_CONFIG.MODELS.LOW.models);
                        const padding = RETRY_CONFIG.MODEL_CYCLING.allModelsCooldownPadding || 0;
                        waitSec = Math.max(waitSec, minRemain + padding);
                    }
                    debugLog(`[TRANSLATE_CHUNK_RETRY] Rate limit retry ${windowAttempt}/${MAX_CHUNK_WINDOWS}, waiting ${waitSec}s`);
                }
                waitSec = this.retryManager.jitterDelay(waitSec);
                //debugLog(`[TRANSLATE_CHUNK_RETRY] idx=${index} window=${windowAttempt} wait=${waitSec}s`);

                await this.retryManager.waitSeconds(waitSec);
                // Open a fresh retry window
                this.retryManager.resetCounters();
            }

            // Debug logging for translation results
            if (!result || result.trim().length === 0) {
                console.warn(`[TRANSLATE_TEXT] Empty result for chunk ${index + 1}/${totalChunks}`);
                console.warn(`[TRANSLATE_TEXT] Input chunk:`, inputScript[index].slice(0, 100) + '...');
                result = this.getAiT()('openai.progress_chunk_failed', { index: index + 1 });
            }

            response.push(result);

            // Send progress update if enabled and Discord message is available
            if (showProgress && discordMessage && userid) {
                const progress = Math.round(((index + 1) / totalChunks) * 100);
                const currentModel = this.getCurrentModelForTranslation(modelTier);
                const currentModelDisplay = currentModel ? currentModel.display : 'Unknown';
                await this.sendProgressMessage(discordMessage, userid,
                    this.getAiT()('openai.progress_translate_chunk', {
                        current: index + 1,
                        total: totalChunks,
                        percent: progress,
                        model: currentModelDisplay
                    }));
            }
        }
        return response;

    }
    async handleTranslate(inputStr, discordMessage, discordClient, userid, mode, modelTier = 'LOW', assetOptions = {}) {
        let lv = await VIP.viplevelCheckUser(userid, this._vipPlatform);
        let limit = TRANSLATE_LIMIT_PERSONAL[lv];

        let translateScript, textLength;
        try {
            const result = await this.getText(inputStr, mode, discordMessage, discordClient, userid, assetOptions);
            translateScript = result.translateScript;
            textLength = result.textLength;
        } catch (error) {
            // Handle validation errors thrown from getText
            const isValidationError = isOpenAiValidationError;
            if (isValidationError(error.message)) {
                return { text: error.message };
            }
            // Re-throw other errors
            throw error;
        }

        // Final check (though getText should have caught most issues already)
        const t = this.getAiT();
        if (textLength > limit) {
            return {
                text: t('openai.text_over_vip_limit', {
                    levelLabel: this.getPatreonLevelLabel(lv),
                    limit: limit.toLocaleString()
                })
            };
        }
        if (textLength === 0) return { text: t('openai.no_content_to_translate') };

        // Always show progress for all translations
        const showProgress = true;
        const chunkCount = Array.isArray(translateScript) ? translateScript.length : 1;

        // Send initial analysis message if text is long enough
        if (showProgress && discordMessage && userid) {
            // Get the actual model that will be used for translation
            const actualModel = this.getCurrentModelForTranslation(modelTier);
            const modelDisplay = actualModel ? actualModel.display : (mode.display || modelTier);

            // Check if there are any attachments that need processing
            const hasAttachments = discordMessage?.attachments?.size > 0;
            const hasReplyAttachments = discordMessage?.type === 19 && discordMessage?.reference;
            const needsFileProcessing = hasAttachments || hasReplyAttachments;

            // Simplified time estimation for large files to avoid lag
            let estimatedTime = 0;
            let timeStr = '';

            const t = this.getAiT();

            if (textLength > ANALYSIS_REPORT_LIMITS.SIZE_THRESHOLDS.VERY_LARGE) {
                timeStr = t('openai.time_hours_segmented');
            } else if (textLength > ANALYSIS_REPORT_LIMITS.SIZE_THRESHOLDS.LARGE) {
                const hours = Math.max(1, Math.ceil(textLength / ANALYSIS_REPORT_LIMITS.TIME_ESTIMATION.CHARS_PER_HOUR));
                timeStr = t('openai.time_hours_plus', { hours });
            } else {
                // For smaller files, use detailed estimation
                // Add file processing time if needed
                if (needsFileProcessing) {
                    estimatedTime += ANALYSIS_REPORT_LIMITS.TIME_ESTIMATION.FILE_PROCESSING_BASE_TIME;
                }

                // Glossary generation time estimation (dynamic based on chunk count)
                if (textLength > 20_000) {
                    // Base time for glossary generation: 2 minutes
                    // Additional time per chunk: 0.5-1 minute depending on content complexity
                    const baseGlossaryTime = 2 * 60; // 2 minutes base
                    const perChunkTime = Math.min(60, Math.max(30, chunkCount * 8)); // 30-60 seconds per chunk, max 1 minute
                    const complexityFactor = Math.min(1.5, Math.max(0.8, textLength / 50_000)); // 0.8-1.5x based on text length
                    estimatedTime += Math.round((baseGlossaryTime + perChunkTime) * complexityFactor);
                }

                // Translation chunk time estimation (dynamic based on content complexity)
                const baseChunkTime = 90; // 90 seconds base per chunk
                const complexityFactor = Math.min(1.3, Math.max(0.7, textLength / (chunkCount * 5000))); // Complexity based on avg chars per chunk
                const avgChunkTime = Math.round(baseChunkTime * complexityFactor);
                estimatedTime += chunkCount * avgChunkTime;

                timeStr = estimatedTime < 60
                    ? t('openai.time_seconds', { seconds: estimatedTime })
                    : t('openai.time_minutes', { minutes: Math.ceil(estimatedTime / 60) });
            }

            let analysisMessage = t('openai.progress_analysis_header');

            if (textLength > 10_000_000) {
                analysisMessage += t('openai.progress_length_m_plus', {
                    value: Math.round(textLength / 1_000_000)
                });
            } else if (textLength > 1_000_000) {
                analysisMessage += t('openai.progress_length_m', {
                    value: (textLength / 1_000_000).toFixed(1)
                });
            } else {
                analysisMessage += t('openai.progress_length', { count: textLength.toLocaleString() });
            }

            if (textLength <= 500_000) {
                analysisMessage += t('openai.progress_chunks', { count: chunkCount });
            }

            analysisMessage += t('openai.progress_estimated', { time: timeStr }) +
                t('openai.progress_model', { model: modelDisplay });

            if (needsFileProcessing) {
                analysisMessage += t('openai.progress_attachment');
            }

            if (textLength > 2_000_000) {
                analysisMessage += t('openai.progress_large_file');
            }

            analysisMessage += t('openai.progress_starting');

            await this.sendProgressMessage(discordMessage, userid, analysisMessage);
        }

        // Auto-build glossary if text length is large (over 20,000 characters)
        // Use adaptive sampling with maximum 30 samples for all file sizes
        let autoGlossary = null;
        if (textLength > 20_000) {
            try {
                if (showProgress && discordMessage && userid) {
                    await this.sendProgressMessage(discordMessage, userid,
                        this.getAiT()('openai.progress_glossary_start'));
                }
                autoGlossary = await this.buildAutoGlossaryFromChunks(translateScript, mode, modelTier, discordMessage, userid);
            } catch (error) {
                console.error('[GLOSSARY] 自動生成 Glossary 失敗，將在無 Glossary 情況下繼續翻譯。', error);
            }
        }

        let response = await this.translateText(translateScript, mode, modelTier, autoGlossary, discordMessage, userid, showProgress);
        response = response.join('\n');

        // Debug logging for final response
        //debugLog(`[HANDLE_TRANSLATE] Final response length: ${response.length}`);
        //debugLog(`[HANDLE_TRANSLATE] First 200 chars of response:`, response.substring(0, 200));

        if (!response || response.trim().length === 0) {
            console.error(`[HANDLE_TRANSLATE] Empty final response!`);
            response = t('openai.progress_translate_failed_empty');
        }

        // Send completion message if progress was shown
        if (showProgress && discordMessage && userid) {
            const translatedTextLength = response.length;
            const lengthRatio = textLength > 0 ? (translatedTextLength / textLength * 100).toFixed(1) : 0;
            const glossaryLine = autoGlossary && Object.keys(autoGlossary).length > 0
                ? t('openai.progress_translate_done_glossary', { count: Object.keys(autoGlossary).length })
                : '';

            await this.sendProgressMessage(discordMessage, userid,
                t('openai.progress_translate_done', {
                    source: textLength.toLocaleString(),
                    output: translatedTextLength.toLocaleString(),
                    ratio: lengthRatio,
                    chunks: chunkCount,
                    glossary_line: glossaryLine
                }));
        }

        if (textLength > 1900) {
            let fileContent = response;
            if (autoGlossary && Object.keys(autoGlossary).length > 0) {
                const glossaryHeader = t('openai.glossary_header');
                const glossaryBody = Object.entries(autoGlossary)
                    .map(([original, translation]) => `- "${original}" -> "${translation}"`)
                    .join('\n');
                fileContent += glossaryHeader + glossaryBody + '\n';
            }
            let sendfile = await this.createFile(fileContent);
            return { fileText: t('openai.progress_output_attachment'), sendfile };
        }
        return { text: response }

    }
    splitTextByTokens(text, inputTokenLimit) {
        const results = [];
        let remains = text;

        // 計算動態 TOKEN 限制，但設定 8000 字符的硬性上限
        const dynamicTokenLimit = Math.max(1, Math.floor((Number.isFinite(inputTokenLimit) ? inputTokenLimit : 1000) * 0.8));
        const maxCharLimit = 8000; // 硬性字符上限，防止 AI 處理過多文字時出錯

        // Early return for short texts that don't need splitting
        if (text.length <= maxCharLimit) {
            const tokens = encode(text);
            if (tokens.length <= dynamicTokenLimit) {
                return [text];
            }
        }

        while (remains.length > 0) {
            const tokens = encode(remains);
            const totalTokens = tokens.length || 1;

            // 計算基於 TOKEN 的字符限制
            let tokenBasedOffset = (totalTokens > dynamicTokenLimit)
                ? Math.floor(dynamicTokenLimit * remains.length / totalTokens)
                : remains.length;

            // 取 TOKEN 限制和字符限制的較小值
            let offset = Math.min(tokenBasedOffset, maxCharLimit);
            let subtext = remains.slice(0, Math.max(0, offset));


            // 精確調整到不超過 TOKEN 限制
            while (encode(subtext).length > dynamicTokenLimit && offset > 0) {
                offset--;
                subtext = remains.slice(0, Math.max(0, offset));
            }

            // 如果達到字符上限但 TOKEN 未超限，也要分割（防止 AI 出錯）
            // 但只有在實際文字長度接近字符上限時才分割
            if (offset >= maxCharLimit && remains.length > maxCharLimit * 0.9 && encode(subtext).length <= dynamicTokenLimit) {
                // 在字符上限附近尋找合適的分割點
                let bound = Math.min(Math.floor(maxCharLimit * 1.05), remains.length);
                let found = false;

                // 優先尋找句子結尾
                for (let i = maxCharLimit; i < bound; i++) {
                    if (/[。！!]|(\. )/.test(remains[i])) {
                        results.push(remains.slice(0, Math.max(0, i + 1)));
                        remains = remains.slice(Math.max(0, i + 1));
                        found = true;
                        break;
                    }
                }

                // 如果沒找到句子結尾，尋找換行符
                if (!found) {
                    let newlineIndex = subtext.lastIndexOf('\n');
                    if (newlineIndex !== -1 && newlineIndex > maxCharLimit * 0.8) {
                        results.push(remains.slice(0, Math.max(0, newlineIndex + 1)));
                        remains = remains.slice(Math.max(0, newlineIndex + 1));
                        found = true;
                    }
                }

                // 如果都沒找到合適的分割點，強制在字符上限處分割
                if (!found) {
                    results.push(remains.slice(0, Math.max(0, maxCharLimit)));
                    remains = remains.slice(Math.max(0, maxCharLimit));
                    found = true;
                }

                if (found) continue;
            }

            // 標準的 TOKEN 限制分割邏輯
            let bound = Math.min(Math.floor(offset * 1.05), remains.length);
            let found = false;
            for (let i = offset; i < bound; i++) {
                if (/[。！!]|(\. )/.test(remains[i])) {
                    results.push(remains.slice(0, Math.max(0, i + 1)));
                    remains = remains.slice(Math.max(0, i + 1));
                    found = true;
                    break;
                }
            }

            // 沒有找到分割條件1，嘗試分割條件2
            if (!found) {
                let newlineIndex = subtext.lastIndexOf('\n');
                if (newlineIndex !== -1) {
                    results.push(remains.slice(0, Math.max(0, newlineIndex + 1)));
                    remains = remains.slice(Math.max(0, newlineIndex + 1));
                } else {
                    // 直接把整段當成一段
                    results.push(remains);
                    remains = '';
                }
            }
        }

        return results;
    }

}
class ChatAi extends OpenAI {
    constructor() {
        super();
    }

    async handleChatAi(inputStr, mode, userid, modelTier = 'LOW') {
        try {
            // Get the current model if it's LOW tier with multiple models
            const currentModel = this.getCurrentModel(modelTier);
            if (!currentModel) {
                console.error(`[CHAT_AI] No valid model found for tier ${modelTier}`);
                return this.getAiT()('openai.model_not_found', { tier: modelTier });
            }
            const modelName = currentModel.name || mode.name;

            const chatPayload = {
                "model": modelName,
                "messages": [
                    {
                        "role": "system",
                        "content": SYSTEM_PROMPT
                    },
                    {
                        "role": "user",
                        "content": `${inputStr.replace(/^\.ai[mh]?/i, '')}`
                    }
                ]
            };
            this.applyOpenRouterRequestExtras(chatPayload, { currentModelName: modelName, modelTier });
            let response = await this.openai.chat.completions.create(chatPayload)

            const cleaned = this.cleanAiResponse(this.extractChatCompletionText(response));
            if (this.isUnusableAiResponse(cleaned)) {
                console.warn(`[CHAT_AI] Unusable response from ${modelName}, cycling model`);
                throw new Error('Unusable AI response');
            }
            this.retryManager.resetCounters();
            return cleaned;
        } catch (error) {
            return await this.handleApiError(error, this.handleChatAi, modelTier, false, inputStr, mode, userid);
        }
    }
}

// Create instances AFTER all class definitions
// eslint-disable-next-line no-unused-vars
const openai = new OpenAI();
const chatAi = new ChatAi();
const imageAi = new ImageAi();
const translateAi = new TranslateAi();

class CommandHandler {
    constructor() {
        this.commands = {
            ait: this.handleTranslateCommand,
            aitm: this.handleTranslateCommand,
            aith: this.handleTranslateCommand,
            aimage: this.handleImageCommand,
            aimageh: this.handleImageCommand,
            ai: this.handleChatCommand,
            aim: this.handleChatCommand,
            aih: this.handleChatCommand
        };
    }

    async processCommand(params) {
        // eslint-disable-next-line no-unused-vars
        const { inputStr, mainMsg, groupid, discordMessage, userid, discordClient, botname, locale, t } = params;
        const i18nParams = { locale, t };
        const resolvedLocale = locale || i18n.DEFAULT_LOCALE;
        chatAi._locale = resolvedLocale;
        translateAi._locale = resolvedLocale;
        imageAi._locale = resolvedLocale;
        chatAi._vipPlatform = botname;
        translateAi._vipPlatform = botname;
        imageAi._vipPlatform = botname;

        let replyMessage = params.replyContent || "";
        // Only try to get reply content if using Discord and not prefetched
        if (!replyMessage && botname === "Discord" && discordMessage) {
            replyMessage = await handleMessage.getReplyContent(discordMessage);
        }

        const hasArg = !!mainMsg[1];
        const hasReply = !!(replyMessage && replyMessage.trim().length > 0);

        // Attachments: live Discord or Gateway-prefetched meta for Roll Worker
        const hasAttachments = Boolean(
            (params.attachmentsMeta && params.attachmentsMeta.length > 0)
            || (discordMessage && discordMessage.attachments && discordMessage.attachments.size > 0)
        );
        const hasReplyAttachments = Boolean(
            (params.replyAttachmentsMeta && params.replyAttachmentsMeta.length > 0)
            || (discordMessage && discordMessage.type === 19 && discordMessage.reference)
        );

        const command = mainMsg[0].toLowerCase().replace(/^\./, '');

        if (!hasArg && hasReply) {
            params.inputStr = `${replyMessage}`;
        } else if (mainMsg[1] === 'help') {
            return { text: getHelpMessage(i18nParams), quotes: true };
        } else if (!hasArg && !hasReply && !hasAttachments && !hasReplyAttachments) {
            // Bare Discord .ai* (no help/arg/reply/attachments) on Worker → Gateway live context.
            if (
                botname === 'Discord'
                && !discordMessage
                && !discordClient
                && process.env.ROLL_WORKER_MODE === 'true'
            ) {
                return { needsLocal: true, moduleName: 'openai' };
            }
            return { text: getHelpMessage(i18nParams), quotes: true };
        }

        // Text-only and prefetched-attachment flows run on Worker.
        // (Progress channel messages are skipped when discordMessage is null.)

        if (this.commands[command]) {
            return await this.commands[command](params);
        }

        return { text: '' };
    }

    async handleTranslateCommand(params) {
        const { inputStr, mainMsg, discordMessage, discordClient, userid, botname, locale, t,
            attachmentsMeta, replyAttachmentsMeta } = params;
        const translate = getT({ locale, t });
        const rply = { default: 'on', type: 'text', text: '', quotes: true };

        // If not using Discord, inform the user
        if (botname !== "Discord") {
            rply.text = translate('openai.discord_only_translate');
            return rply;
        }

        // No keys (or test strip): fail fast — avoid handleApiError retry hangs.
        if (!translateAi.apiKeys?.length || !translateAi.openai) {
            rply.text = translate('openai.api_keys_missing');
            return rply;
        }

        let modelType = 'LOW';
        if (/^.aitm$/i.test(mainMsg[0])) {
            let lv = await VIP.viplevelCheckUser(userid, botname);
            if (lv < 1) {
                rply.text = translate('openai.vip_required_translate');
                return rply;
            }
            modelType = 'MEDIUM';
        } else if (/^.aith$/i.test(mainMsg[0])) {
            if (!isAdminUser(userid)) {
                rply.text = translate('openai.admin_required_translate');
                return rply;
            }
            modelType = 'HIGH';
        }

        // Get the actual model configuration for translation
        let modelConfig = AI_CONFIG.MODELS[modelType];
        if (modelType === 'LOW') {
            // For LOW tier, we need to ensure we only use models with TOKEN >= 10,000
            const validModels = AI_CONFIG.MODELS.LOW.models.filter(model =>
                model.token && model.token >= 10_000
            );
            if (validModels.length === 0) {
                rply.text = translate('openai.no_translate_models', {
                    models: AI_CONFIG.MODELS.LOW.models.map(m => `${m.display}(${m.token})`).join(', ')
                });
                return rply;
            }
            // Create a modified model config with only valid models
            modelConfig = {
                ...AI_CONFIG.MODELS.LOW,
                models: validModels
            };
        }

        try {
            const { filetext, sendfile, text } = await translateAi.handleTranslate(
                inputStr, discordMessage, discordClient, userid, modelConfig, modelType,
                { attachmentsMeta, replyAttachmentsMeta }
            );

            filetext && (rply.fileText = filetext);
            sendfile && (rply.fileLink = [sendfile]);
            text && (rply.text = text);
        } catch (error) {
            if (isOpenAiValidationError(error.message)) {
                rply.text = error.message;
            } else {
                // Re-throw other errors to be handled by the existing error handling
                throw error;
            }
        }

        return rply;
    }

    async handleImageCommand(params) {
        const { inputStr, mainMsg, userid, botname, locale, t } = params;
        const translate = getT({ locale, t });
        const rply = { default: 'on', type: 'text', text: '', quotes: true };

        // If not using Discord, inform the user
        if (botname !== "Discord") {
            rply.text = translate('openai.discord_only_image');
            return rply;
        }

        if (!isAdminUser(userid)) {
            rply.text = translate('openai.admin_required_image');
            return rply;
        }

        const imageModelType = /^.aimageh$/i.test(mainMsg[0]) ? 'IMAGE_HIGH' : 'IMAGE_LOW';
        rply.text = await imageAi.handleImageAi(inputStr, imageModelType);

        return rply;
    }

    async handleChatCommand(params) {
        const { inputStr, mainMsg, userid, botname, discordMessage, discordClient, locale, t,
            attachmentsMeta, replyAttachmentsMeta } = params;
        const translate = getT({ locale, t });
        const rply = { default: 'on', type: 'text', text: '', quotes: true };

        let modelType = 'LOW';
        if (/^.aim$/i.test(mainMsg[0])) {
            let lv = await VIP.viplevelCheckUser(userid, botname);
            if (lv < 1) {
                rply.text = translate('openai.vip_required_chat');
                return rply;
            }
            modelType = 'MEDIUM';
        } else if (/^.aih$/i.test(mainMsg[0])) {
            if (!isAdminUser(userid)) {
                rply.text = translate('openai.admin_required_chat');
                return rply;
            }
            modelType = 'HIGH';
        }
        let processedInput = inputStr;
        // Discord live message OR prefetched attachment meta on Roll Worker
        const assetOptions = { attachmentsMeta, replyAttachmentsMeta };
        const hasPrefetch = (attachmentsMeta?.length > 0) || (replyAttachmentsMeta?.length > 0);
        if ((botname === "Discord" && discordMessage) || (botname === "Discord" && hasPrefetch)) {
            try {
                const currentModel = chatAi.getCurrentModel(modelType);
                const result = await translateAi.getText(
                    inputStr, currentModel, discordMessage, discordClient, userid, assetOptions
                );
                if (result.translateScript && result.translateScript.length > 0) {
                    processedInput = result.translateScript.join('\n');
                }
            } catch (error) {
                if (isOpenAiValidationError(error.message)) {
                    rply.text = error.message;
                    return rply;
                }
                console.error('[CHAT_FILE_ERROR]', error);
            }

            const replyContent = await handleMessage.getReplyContent(discordMessage);
            if (replyContent) {
                processedInput = `${replyContent}\n${processedInput.replace(/^\.ai[mh]?/i, '')} `;
            }
        }

        rply.text = await chatAi.handleChatAi(processedInput, AI_CONFIG.MODELS[modelType], userid, modelType);
        return rply;
    }
}

const commandHandler = new CommandHandler();

const rollDiceCommand = async function (params) {
    if (/^\.chat$/i.test(params.mainMsg?.[0])) {
        // Preserve the normal .ai checks and use only explicitly quoted context.
        // Never forward session cookies or store a separate conversation history.
        const question = params.inputStr.replace(/^\s*\.chat(?:\s+|$)/i, '');
        const quoted = params.botname === 'Discord' && !params.discordMessage
            ? params.replyContent?.trim() : '';
        const body = quoted && question && params.mainMsg[1] !== 'help' ? quoted + '\n' + question : question;
        return commandHandler.processCommand({
            ...params,
            mainMsg: ['.ai', ...params.mainMsg.slice(1)],
            inputStr: body ? '.ai ' + body : '.ai'
        });
    }
    return await commandHandler.processCommand(params);
};

/** Discord slash addChoices rejects undefined name/value (no AI_MODEL_* env on CI). */
function slashModelChoices(...tiers) {
	return tiers
		.map((tier) => ({ name: tier?.display, value: tier?.type }))
		.filter((choice) => choice.name && choice.value);
}

function withOptionalModelChoices(option, choices) {
	if (choices.length > 0) option.addChoices(...choices);
	return option;
}

const discordCommand = [
    {
        data: new SlashCommandBuilder()
            .setName('ai')
            .setDescription('AI助手對話功能')
            .addStringOption(option =>
                option.setName('message')
                    .setDescription('要討論的內容')
                    .setRequired(false))
            .addAttachmentOption(option =>
                option.setName('file')
                    .setDescription('要討論的檔案 (支援 .txt, .pdf, .docx, 圖像)')
                    .setRequired(false))
            .addStringOption(option =>
                withOptionalModelChoices(
                    option.setName('model')
                        .setDescription('AI模型選擇')
                        .setRequired(false),
                    slashModelChoices(
                        AI_CONFIG.MODELS.LOW,
                        AI_CONFIG.MODELS.MEDIUM,
                        AI_CONFIG.MODELS.HIGH
                    )
                )),
        async execute(interaction) {
            const t = getInteractionT(interaction);
            const modelType = interaction.options.getString('model') || AI_CONFIG.MODELS.LOW.type;
            const model = Object.values(AI_CONFIG.MODELS).find(m => m.type === modelType);
            const message = interaction.options.getString('message');
            const file = interaction.options.getAttachment('file');

            if (!message && !file) {
                return t('openai.slash_ai_input_required');
            }

            if (file) {
                interaction.attachments = new Map([[file.id, file]]);
                return {
                    inputStr: `${model.prefix.chat} ${message || ''}`.trim(),
                    discordMessage: interaction,
                    isInteraction: true
                };
            }

            return `${model.prefix.chat} ${message}`;
        }
    },
    {
        data: new SlashCommandBuilder()
            .setName('tran')
            .setDescription('AI翻譯功能')
            .addStringOption(option =>
                option.setName('text')
                    .setDescription('要翻譯的文字內容')
                    .setRequired(false))
            .addAttachmentOption(option =>
                option.setName('file')
                    .setDescription('要翻譯的檔案 (支援 .txt, .pdf, .docx, 圖像)')
                    .setRequired(false))
            .addStringOption(option =>
                withOptionalModelChoices(
                    option.setName('model')
                        .setDescription('AI模型選擇')
                        .setRequired(false),
                    slashModelChoices(
                        AI_CONFIG.MODELS.LOW,
                        AI_CONFIG.MODELS.MEDIUM,
                        AI_CONFIG.MODELS.HIGH
                    )
                )),
        async execute(interaction) {
            const t = getInteractionT(interaction);
            const modelType = interaction.options.getString('model') || AI_CONFIG.MODELS.LOW.type;
            const model = Object.values(AI_CONFIG.MODELS).find(m => m.type === modelType);
            const text = interaction.options.getString('text');
            const file = interaction.options.getAttachment('file');

            if (!text && !file) {
                return t('openai.slash_tran_input_required');
            }

            if (file) {
                interaction.attachments = new Map([[file.id, file]]);
                return {
                    inputStr: `${model.prefix.translate} ${text || ''}`.trim(),
                    discordMessage: interaction,
                    isInteraction: true
                };
            }

            return `${model.prefix.translate} ${text}`;
        }
    },
    {
        data: new SlashCommandBuilder()
            .setName('image')
            .setDescription('AI圖像生成功能 (需HKTRPG管理員)')
            .addStringOption(option =>
                option.setName('prompt')
                    .setDescription('圖像描述')
                    .setRequired(true))
            .addStringOption(option =>
                withOptionalModelChoices(
                    option.setName('model')
                        .setDescription('圖像模型選擇')
                        .setRequired(false),
                    slashModelChoices(
                        AI_CONFIG.MODELS.IMAGE_LOW,
                        AI_CONFIG.MODELS.IMAGE_HIGH
                    )
                )),
        async execute(interaction) {
            const modelType = interaction.options.getString('model') || AI_CONFIG.MODELS.IMAGE_LOW.type;
            const model = Object.values(AI_CONFIG.MODELS).find(m => m.type === modelType);
            return `${model.prefix} ${interaction.options.getString('prompt')}`;
        }
    }
];

const webCommand = false;

module.exports = {
    rollDiceCommand,
    initialize,
    getHelpMessage,
    prefixs,
    gameType,
    gameName,
    discordCommand,
    webCommand,
    fetchDiscordAttachment,
    OPENAI_ATTACHMENT_MAX_BYTES,
};

/**
 * gpt-tokenizer
 * 設計計算Token上限
 *
 * 首先，每個Token都是由一個字元組成，所以我們先計算字元上限
 * 先將整個內容放進tokenizer
 * 如果<於token 上限，則直接回傳
 * 完成
 *
 * 如不,
 * 進行分割，將內容分割成數個字串
 * 並將每個字串放進tokenizer
 *
 *
 * 分割條件
 * 1. 以句號分割
 * 2. 以逗號分割
 * 3. 以行來分割
 * 4. 以空格分割
 * 5. 以字數分割
 *
 */