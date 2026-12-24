'use strict';

// Only the isolated package installs these modules. The ARM job verifies their runtime availability.
/* eslint n/no-missing-require: ["error", { "allowModules": ["@discordjs/voice"] }] */

const { Probe, singleJoin } = require('./probe');
const { openCodec } = require('./audio');

function settings(args, env) {
    if (args.length !== 1 || args[0] !== '--live' || env.CI || env.JEST_WORKER_ID || env.NODE_ENV === 'test') {
        throw new Error('disabled');
    }
    const keys = ['APP', 'GUILD', 'ROOM', 'TEXT'];
    const ids = keys.map(key => env[`VOICE_0A_${key}`]);
    const token = env.VOICE_0A_TOKEN;
    if (!token || !ids.every(id => /^\d{17,20}$/.test(id)) || new Set(ids).size !== ids.length) {
        throw new Error('configuration');
    }
    const [self, guild, room, text] = ids;
    return { self, guild, room, text, token };
}

function controls(probe) {
    const ready = probe.eligible() && !probe.botRoom && probe.closing.size === 0 && !probe.run;
    const count = `已同意 ${probe.consent.size}／${probe.members.size} 人（不包括測試 Bot）。`;
    let status = '仍在核實頻道名單。請等候至少兩名測試者入房，其他 Bot 請先離開。';
    if (probe.closed) status = '測試已結束。';
    else if (probe.run?.started != null) status = '已開始錄音。現在說出的內容會用於分軌測試，最多五分鐘。';
    else if (probe.run) status = '正在連接語音頻道及核實參與者，尚未開始錄音。';
    else if (probe.awaitingServer) status = '語音伺服器暫時無法使用，已停止測試。請等候 Discord 重新分配。';
    else if (!probe.wasRecording && ['join-failed', 'join-timeout'].includes(probe.reason)) {
        status = '未能建立語音連線，錄音沒有開始。請檢查頻道空位和 Bot 加入權限。';
    } else if (probe.wasRecording) status = '錄音已停止。請等候系統重新核實參與者，按鈕可用後重新同意。';
    else if (ready) status = '尚未收音。請按「同意」參與本輪測試，所有人同意後 Bot 才會加入。';
    else if (!['initial', 'snapshot', 'identify'].includes(probe.reason)) {
        status = '已停止收音或取消連線。請等候系統重新核實參與者及同意狀態。';
    }
    const button = (action, label, style, disabled) => ({
        type: 2, style, custom_id: `v0a:${probe.revision}:${action}`, label, disabled
    });
    return {
        content: ['**HKTRPG 私人語音測試**', status, count,
            '只在記憶體解碼，用於測試分軌、同步及重連。沒有錄音檔、下載或 AI。只保留去識別化技術數據。',
            '按「拒絕」可取消申請，按「停止並撤回」可隨時停止全場收音。再次測試須重新同意。'].join('\n'),
        allowedMentions: { parse: [] },
        components: probe.closed ? [] : [{ type: 1, components: [
            button('agree', '同意', 3, !ready), button('reject', '拒絕', 2, Boolean(probe.run)),
            button('stop', '停止並撤回', 4, false)
        ] }]
    };
}

function handleButton(probe, config, message, interaction) {
    if (!interaction.isButton() || !message || interaction.message.id !== message.id ||
        interaction.guildId !== config.guild || interaction.channelId !== config.text || interaction.user.bot) return;
    const match = /^v0a:(\d+):(agree|reject|stop)$/.exec(interaction.customId);
    if (!match) return;
    // Apply revocation synchronously even for an older version of this control panel.
    const ok = probe.respond(interaction.user.id, Number(match[1]), match[2]);
    let content = '未能接受操作。請確認你仍在指定頻道，並使用最新的測試訊息。';
    if (ok && match[2] !== 'agree') content = '已停止本輪測試。未重新取得全員同意前不會收音。';
    else if (ok) {
        const index = [...probe.consent].indexOf(interaction.user.id);
        content = index === -1 ? '連線未能開始，請重新確認。' :
            `你是本輪測試的第 ${index + 1} 軌。請等候「已開始錄音」提示。`;
    }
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

    function refresh() {
        if (!panel || ending) return;
        const revision = probe.revision;
        edits = edits.then(() => {
            if (!ending && probe.revision === revision) return panel.edit(controls(probe));
        }).catch(() => finish('panel-error'));
    }

    const probe = new Probe({ ...config, connect, report: output, refresh, decoder: () => openCodec().instance });
    const timer = setInterval(() => {
        try { probe.tick(); } catch { finish('probe-error'); }
    }, 100);

    function finish(reason) {
        if (ending) return;
        ending = true;
        clearInterval(timer);
        probe.stop(reason, true);
        if (reason !== 'operator') runtime.exitCode = 1;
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
        try { probe.gateway(t, d); } catch { finish('gateway-error'); }
        if (probe.closed) finish('guild-deleted');
    });
    // A disconnected Gateway may have discarded the leave payload from destroy().
    function leaveOrphan() {
        if (!ending && !probe.run && probe.botRoom) {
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
            panel = await channel.send(controls(probe));
            refresh();
        } catch { finish('panel-error'); }
    });
    client.on('interactionCreate', interaction => {
        handleButton(probe, config, panel, interaction)?.catch(() => finish('interaction-error'));
    });
    runtime.once('SIGINT', () => finish('operator'));
    runtime.once('SIGTERM', () => finish('operator'));
    return finish;
}

if (require.main === module) {
    try {
        const config = settings(process.argv.slice(2), process.env);
        console.log(JSON.stringify(require('./offline').preflight()));
        launch(config);
    } catch {
        console.error('未登入。請核對獨立測試設定、啟動參數及離線預檢結果。');
        process.exitCode = 1;
    }
}

module.exports = { settings, controls, handleButton, bindClient };
