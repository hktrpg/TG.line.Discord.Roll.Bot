'use strict';

// Only the isolated package installs these modules. The ARM job verifies their runtime availability.
/* eslint n/no-missing-require: ["error", { "allowModules": ["@discordjs/voice"] }] */

const { Probe, singleJoin } = require('./probe');
const { openCodec } = require('./audio');

function settings(args, env) {
    if (args.length !== 1 || !['--live', '--register'].includes(args[0]) || env.CI || env.JEST_WORKER_ID || env.NODE_ENV === 'test') {
        throw new Error('disabled');
    }
    const keys = ['APP', 'GUILD', 'ROOM', 'TEXT'];
    const ids = keys.map(key => env[`VOICE_0A_${key}`]);
    const token = env.VOICE_0A_TOKEN;
    if (!token || !ids.every(id => /^\d{17,20}$/.test(id)) || new Set(ids).size !== ids.length) {
        throw new Error('configuration');
    }
    const [self, guild, room, text] = ids;
    return { self, guild, room, text, token, register: args[0] === '--register' };
}

const commands = [
    { name: 'join', description: '加入指定私人語音頻道，立即開始分軌收音測試（最多五分鐘）' },
    { name: 'stop', description: '立即取消連線或停止全場語音測試' }
];

// Never bulk-replace application commands or write to a global command manager.
async function guildCommands(manager, register) {
    const list = await manager.fetch();
    const existing = [...list.values()];
    const matched = commands.map(spec => {
        const cmd = existing.find(c => c.name === spec.name && c.type === 1);
        if (cmd && (cmd.description !== spec.description || cmd.options?.length)) throw new Error('conflict');
        if (!cmd && !register) throw new Error('missing');
        return cmd;
    });
    const ids = new Map();
    for (const [i, spec] of commands.entries()) {
        const cmd = matched[i] ?? await manager.create(spec);
        ids.set(spec.name, cmd.id);
    }
    return ids;
}

function controls(probe) {
    let status = '未收音。請在指定語音頻道內使用 /join，一人執行即可開始。';
    if (probe.closed) status = '測試已結束。';
    else if (probe.run?.announcing) status = '🔴 已開始錄音。現在說出的內容會用於分軌測試，最多五分鐘。';
    else if (probe.run) status = '正在連接語音頻道及核實參與者，尚未開始錄音。連線成功後會自動開始。';
    else if (probe.awaitingServer) status = '已停收。請等候 Discord 重新分配語音伺服器。';
    else if (!probe.wasRecording && ['join-failed', 'join-timeout'].includes(probe.reason)) {
        status = '未能建立語音連線，錄音沒有開始。請檢查頻道空位和 Bot 加入權限。';
    } else if (!probe.online || !probe.trusted) status = '已停收。正在重新核實頻道名單。';
    else if (!probe.trustedRoom()) status = '未收音。請先進入指定語音頻道。其他 Bot 或身份不明的帳戶須先離開。';
    else if (probe.wasRecording) status = '錄音已停止。確認 Bot 離房後，可使用 /join 開始新一輪。';
    if (!probe.closed && (probe.leaving || (!probe.run && probe.botRoom))) {
        status += ' 正在等候 Bot 離房。若一直未能確認，請通知測試人員。';
    }
    return {
        content: ['**HKTRPG 私人語音測試**', status, `語音頻道現有 ${probe.members.size} 個帳戶（不包括測試 Bot）。`,
            '測試期間會接收在場及中途加入者的語音，只在記憶體解碼，核對分軌、同步及重連。沒有錄音檔、下載或 AI。只保留去識別化技術數據。',
            '任何在場玩家都可用 /stop 取消連線或停止全場收音。'].join('\n'),
        allowedMentions: { parse: [] },
        components: !probe.run ? [] : [{ type: 1, components: [
            { type: 2, style: 4, custom_id: `v0a:${probe.revision}:stop`, label: '停止收音' }
        ] }]
    };
}

function handleInteraction(probe, config, panel, ids, interaction) {
    if (!panel || interaction.guildId !== config.guild || interaction.channelId !== config.text ||
        interaction.applicationId !== config.self || interaction.user.bot) return;
    let action;
    if (interaction.isChatInputCommand()) {
        if (!ids.has(interaction.commandName) || ids.get(interaction.commandName) !== interaction.commandId) return;
        action = interaction.commandName;
    } else if (interaction.isButton() && interaction.message.id === panel.id &&
        interaction.customId === `v0a:${probe.revision}:stop`) action = 'stop';
    else return;
    const id = interaction.user.id;
    let content;
    if (action === 'stop') {
        content = probe.requestStop(id) ? '已停止本輪測試。' : '沒有可停止的測試，或你不在指定語音頻道。';
    } else if (probe.run) content = '已有測試在進行，毋須重複 /join。';
    else if (probe.join(id)) content = '正在連線。請等候「已開始錄音」提示，可隨時用 /stop 取消。';
    else content = '未開始錄音。請確認你已在指定語音頻道，並查看測試訊息及 Bot 連線狀態。';
    return interaction.reply({ content, flags: 64 });
}

function launch(config) {
    const { Client, Options, GatewayIntentBits, ChannelType, PermissionFlagsBits } = require('discord.js');
    const { joinVoiceChannel } = require('@discordjs/voice');
    const client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
        makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings,
            GuildMemberManager: { maxSize: 10, keepOverLimit: member => member.id === config.self },
            VoiceStateManager: 0 })
    });
    const finish = bindClient(config, client, { ChannelType, PermissionFlagsBits, joinVoiceChannel });
    client.login(config.token).catch(() => finish('login-error'));
}

// Register the Gateway and button handlers without opening a connection.
function bindClient(config, client, { ChannelType, PermissionFlagsBits, joinVoiceChannel }, runtime = process) {
    let panel;
    let ids;
    let lastNotice = 0;
    let due = 0;
    let ending = false;
    let edits = Promise.resolve();
    const output = record => console.log(JSON.stringify(record));
    function connect() {
        const guild = client.guilds.cache.get(config.guild);
        const channel = guild?.channels.cache.get(config.room);
        if (channel?.type !== ChannelType.GuildVoice || !guild.members.me ||
            !channel.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect]) ||
            (channel.userLimit && probe.members.size >= channel.userLimit)) throw new Error('room');
        return joinVoiceChannel({ guildId: guild.id, channelId: config.room, adapterCreator: singleJoin(guild.voiceAdapterCreator, config.room),
            selfMute: true, selfDeaf: false, daveEncryption: true });
    }

    function refresh(published) {
        if (!panel || ending) return;
        const revision = probe.revision;
        edits = edits.then(() => {
            if (ending || probe.revision !== revision) return;
            return panel.edit(controls(probe)).then(() => {
                if (ending || probe.revision !== revision) return;
                lastNotice = performance.now();
                due = lastNotice + 10_000;
                published?.();
            });
        }).catch(() => finish('panel-error'));
    }

    const probe = new Probe({ ...config, connect, report: output, refresh, leave: leaveOrphan, decoder: () => openCodec().instance });
    const timer = setInterval(() => {
        try {
            probe.tick();
            if (probe.run?.started == null) return;
            const now = performance.now();
            if (now - lastNotice > 15_000) finish('notice-timeout');
            else if (now >= due) {
                due = now + 10_000;
                refresh();
            }
        } catch { finish('probe-error'); }
    }, 100);

    function finish(reason) {
        if (ending) return;
        ending = true;
        clearInterval(timer);
        probe.stop(reason, true);
        if (!['operator', 'registered'].includes(reason)) runtime.exitCode = 1;
        output({ ended: reason });
        const shutdown = () => client.destroy().catch(() => { runtime.exitCode = 1; });
        if (!panel || reason === 'panel-error') {
            void shutdown();
            return;
        }
        const limit = setTimeout(shutdown, 3000);
        void edits.then(() => panel.edit(controls(probe))).catch(() => {}).finally(() => {
            clearTimeout(limit);
            void shutdown();
        });
    }

    // Register before login. The raw dispatch is the single writer of roster state.
    client.on('raw', ({ t, d }) => {
        if (ending) return;
        if ((t === 'READY' && (d.user.id !== config.self || d.guilds.some(g => g.id !== config.guild))) ||
            (t === 'GUILD_CREATE' && d.id !== config.guild)) {
            finish('wrong-test-application');
            return;
        }
        if (t === 'CHANNEL_DELETE' && (d.id === config.text || d.id === config.room)) {
            finish('channel-deleted');
            return;
        }
        try { probe.gateway(t, d); } catch { finish('gateway-error'); }
        if (probe.closed) finish('guild-deleted');
    });
    // A disconnected Gateway may have discarded the leave payload from destroy().
    function leaveOrphan() {
        if (!ending && !config.register && !probe.run && (probe.botRoom || probe.leaving)) {
            client.guilds.cache.get(config.guild)?.shard.send({
                op: 4, d: { guild_id: config.guild, channel_id: null, self_deaf: true, self_mute: true }
            });
        }
    }
    client.on('shardResume', leaveOrphan);
    client.on('guildAvailable', leaveOrphan);
    client.on('shardReconnecting', () => probe.disconnect(true));
    client.on('shardDisconnect', () => finish('disconnect'));
    client.on('error', () => finish('client-error'));
    client.on('shardError', () => probe.disconnect(true));
    client.once('clientReady', async () => {
        try {
            if (ending) return;
            leaveOrphan();
            const guild = client.guilds.cache.get(config.guild);
            const channel = guild?.channels.cache.get(config.text);
            if (client.user.id !== config.self || channel?.type !== ChannelType.GuildText) throw new Error('text');
            ids = await guildCommands(guild.commands, config.register);
            if (ending) return;
            if (config.register) return finish('registered');
            panel = await channel.send(controls(probe));
            refresh();
        } catch (error) {
            if (error.message === 'missing') console.error('測試指令未註冊。請在獲准後以 --register 註冊。');
            else if (error.message === 'conflict') console.error('已有同名指令，已停止操作。請檢查測試 Application 及伺服器。');
            finish('panel-error');
        }
    });
    client.on('interactionCreate', interaction => {
        if (!ending) handleInteraction(probe, config, panel, ids, interaction)?.catch(() => finish('interaction-error'));
    });
    runtime.once('SIGINT', () => finish('operator'));
    runtime.once('SIGTERM', () => finish('operator'));
    return finish;
}

if (require.main === module) {
    try {
        const config = settings(process.argv.slice(2), process.env);
        if (!config.register) console.log(JSON.stringify(require('./offline').preflight()));
        launch(config);
    } catch {
        console.error('未登入。請核對獨立測試設定、啟動參數及離線預檢結果。');
        process.exitCode = 1;
    }
}

module.exports = { settings, controls, handleInteraction, bindClient, guildCommands, commands };
