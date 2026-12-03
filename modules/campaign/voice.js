'use strict';

const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { spawn } = require('node:child_process');
const { ChannelType, SlashCommandBuilder, MessageFlags } = require('discord.js');
const {
    joinVoiceChannel,
    entersState,
    VoiceConnectionStatus,
    createAudioPlayer,
    createAudioResource,
    EndBehaviorType,
    StreamType,
    AudioPlayerStatus
} = require('@discordjs/voice');
const Opus = require('opusscript');
const { WEEK, BUILTINS, check, digest, collections, ensureIndexes } = require('./domain');
const { location, builtinFile, mediaRoot, ffmpegBinary } = require('./media');

const command = new SlashCommandBuilder()
    .setName('campaign')
    .setDescription('跑團場次語音及錄音同意')
    .addSubcommand((s) =>
        s
            .setName('bind')
            .setDescription('連結網頁場次到目前語音頻道')
            .addStringOption((o) =>
                o.setName('code').setDescription('場次的一次性配對碼').setRequired(true)
            )
    );
for (const [name, description] of Object.entries({
    record: '開始本場錄音',
    consent: '同意收錄本人的語音及雲端處理',
    withdraw: '立即停止收錄本人的語音',
    end: '結束場次語音',
    status: '查看場次錄音狀態'
})) {
    command.addSubcommand((s) => s.setName(name).setDescription(description));
}

const RATE = 16_000,
    WINDOW = 60_000;
function wavHeader(bytes) {
    const header = Buffer.alloc(44);
    header.write('RIFF');
    header.writeUInt32LE(bytes + 36, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(RATE, 24);
    header.writeUInt32LE(RATE * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(bytes, 40);
    return header;
}
// Preserve quiet gaps within each track. Each window carries its session-time offset,
// so silence before a late arrival never gets uploaded as billable audio.
class SpeakerTrack {
    constructor(save) {
        this.save = save;
        this.window = null;
        this.bytes = 0;
    }
    append(pcm, elapsed) {
        if (this.window && elapsed - this.start >= WINDOW) this.flush();
        if (!this.window) {
            this.window = Buffer.alloc((((WINDOW + 200) * RATE) / 1000) * 2);
            this.start = Math.max(0, Math.round(elapsed));
        }
        const expected = Math.round(((elapsed - this.start) * RATE) / 1000) * 2;
        const cursor = expected - this.bytes > RATE * 0.08 * 2 ? expected : this.bytes;
        if (cursor + pcm.length > this.window.length) {
            this.flush();
            this.append(pcm, elapsed);
            return;
        }
        pcm.copy(this.window, cursor);
        this.bytes = cursor + pcm.length;
    }
    flush() {
        if (this.bytes)
            this.save(
                Buffer.concat([wavHeader(this.bytes), this.window.subarray(0, this.bytes)]),
                this.start
            );
        this.window = null;
        this.bytes = 0;
    }
}
function runtime(getDb) {
    const active = new Map();
    async function finish(state, notice) {
        if (state.closing) return state.closing;
        state.recording = false;
        state.closing = (async () => {
            clearInterval(state.timer);
            for (const id of state.listeners.keys()) unsubscribe(state, id);
            state.player.stop(true);
            if (state.connection.state.status !== VoiceConnectionStatus.Destroyed)
                state.connection.destroy();
            await Promise.allSettled(state.writes);
            await state.c.live.deleteOne({ _id: state.guild, instance: state.instance });
            if (notice) await state.channel.send(notice).catch(() => {});
        })().finally(() => {
            if (active.get(state.guild) === state) active.delete(state.guild);
        });
        return state.closing;
    }
    function unsubscribe(state, id) {
        const listener = state.listeners.get(id);
        if (!listener) return;
        state.listeners.delete(id);
        listener.stream.destroy();
        listener.track.flush();
        listener.opus.delete();
    }
    function subscribe(state, member) {
        const id = member.id;
        check(
            !member.user.bot && member.voice.channelId === state.channel.id,
            403,
            '請先加入已綁定的語音頻道'
        );
        if (state.listeners.has(id)) return;
        const opus = new Opus(RATE, 1, Opus.Application.AUDIO);
        const track = new SpeakerTrack((data, offset) => {
            const mediaId = randomUUID();
            const save = (async () => {
                await fs.writeFile(location(mediaId, '.source'), data, { mode: 0o600, flag: 'wx' });
                await state.c.media.insertOne({
                    _id: mediaId,
                    session: state.session,
                    campaign: state.campaign,
                    name: member.displayName + ' · ' + Math.floor(offset / 1000) + 's',
                    speaker: member.displayName,
                    speakerId: id,
                    offset,
                    expires: new Date(Date.now() + WEEK),
                    state: 'uploaded'
                });
            })().catch(() => {
                void finish(state, '錄音儲存失敗，場次語音已停止。').catch(console.error);
            });
            state.writes.add(save);
            save.finally(() => state.writes.delete(save));
        });
        const stream = state.connection.receiver.subscribe(id, {
            end: { behavior: EndBehaviorType.Manual }
        });
        state.listeners.set(id, { opus, track, stream });
        stream.on('data', (packet) => {
            if (!state.recording || state.listeners.get(id)?.stream !== stream) return;
            try {
                track.append(Buffer.from(opus.decode(packet)), performance.now() - state.epoch);
            } catch {
                unsubscribe(state, id);
                void state.channel
                    .send('一個音軌解碼失敗，該玩家請重新使用 /campaign consent。')
                    .catch(() => {});
            }
        });
        stream.on('error', () => {
            if (state.listeners.get(id)?.stream === stream) unsubscribe(state, id);
        });
    }
    async function playerCommand(s, cmd) {
        switch (cmd.action) {
            case 'play': {
                const builtin = BUILTINS.find((x) => x._id === cmd.track);
                const file = builtin ? builtinFile(builtin._id) : location(cmd.track, '.ogg');
                await fs.access(file);
                const decoder = spawn(
                    ffmpegBinary(),
                    [
                        '-nostdin',
                        '-loglevel',
                        'error',
                        '-i',
                        file,
                        '-f',
                        's16le',
                        '-ar',
                        '48000',
                        '-ac',
                        '2',
                        'pipe:1'
                    ],
                    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
                );
                decoder.once('error', (error) => decoder.stdout.destroy(error));
                decoder.once('close', (code) => {
                    if (code && !decoder.killed) s.notice = '配樂解碼失敗';
                });
                const resource = createAudioResource(decoder.stdout, {
                    inputType: StreamType.Raw,
                    inlineVolume: true
                });
                resource.playStream.once('close', () => decoder.kill());
                resource.volume.setVolume(s.volume);
                s.player.play(resource);
                s.resource = resource;
                s.playing = cmd.track;
                break;
            }
            case 'pause':
                s.player.pause();
                break;
            case 'resume':
                s.player.unpause();
                break;
            case 'stop':
                s.player.stop(true);
                s.playing = '';
                break;
            case 'volume':
                s.volume = cmd.volume / 100;
                s.resource?.volume.setVolume(s.volume);
                break;
        }
    }
    async function tick(s) {
        if (s.busy || s.closing) return;
        s.busy = true;
        try {
            const now = Date.now();
            const doc = await s.c.live.findOneAndUpdate(
                { _id: s.guild, instance: s.instance, expires: { $gt: new Date(now) } },
                {
                    $set: {
                        expires: new Date(now + 45_000),
                        playing: s.playing,
                        recording: s.recording,
                        notice: s.notice
                    }
                },
                { returnDocument: 'after' }
            );
            if (!doc || now - s.bound > 6 * 3_600_000) return await finish(s, '場次語音已結束。');
            for (const cmd of doc.commands || []) {
                try {
                    await playerCommand(s, cmd);
                    s.notice = '';
                } catch {
                    s.notice = '曲目播放失敗';
                }
                await s.c.live.updateOne(
                    { _id: s.guild, instance: s.instance },
                    { $pull: { commands: { id: cmd.id } } }
                );
            }
        } finally {
            s.busy = false;
        }
    }
    async function bind(interaction) {
        const guild = interaction.guildId,
            channel = interaction.member.voice.channel;
        check(channel?.type === ChannelType.GuildVoice, 400, '請先加入一般語音頻道');
        check(!active.has(guild), 409, '此伺服器已有進行中的場次');
        await fs.mkdir(mediaRoot(), { recursive: true, mode: 0o700 });
        const db = getDb();
        await ensureIndexes(db);
        const c = collections(db),
            hash = digest(interaction.options.getString('code', true));
        const pair = { 'pair.hash': hash, 'pair.until': { $gt: new Date() } };
        const session = await c.sessions.findOne(pair);
        check(session, 400, '配對碼無效或已到期');
        const instance = randomUUID(),
            now = Date.now();
        await c.live.deleteMany({
            expires: { $lte: new Date(now) },
            $or: [{ _id: guild }, { session: session._id }]
        });
        try {
            await c.live.insertOne({
                _id: guild,
                channel: channel.id,
                session: session._id,
                instance,
                recording: false,
                commands: [],
                expires: new Date(now + 45_000)
            });
        } catch (error) {
            if (error.code === 11_000) check(false, 409, '場次或伺服器已被使用');
            throw error;
        }
        let connection;
        try {
            const consumed = await c.sessions.updateOne(
                { _id: session._id, ...pair },
                { $unset: { pair: '' } }
            );
            check(consumed.modifiedCount, 409, '配對碼已使用');
            connection = joinVoiceChannel({
                guildId: guild,
                channelId: channel.id,
                adapterCreator: interaction.guild.voiceAdapterCreator,
                selfDeaf: false,
                selfMute: false
            });
            await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
            await channel.send({
                content:
                    '已連結場次「' +
                    session.title +
                    '」。GM 使用 /campaign record 開始錄音；每人須自行 /campaign consent，已同意的音軌可送雲端轉錄及生成團錄。',
                allowedMentions: { parse: [] }
            });
            const player = createAudioPlayer();
            const s = {
                c,
                session: session._id,
                campaign: session.campaign,
                gm: interaction.user.id,
                channel,
                guild,
                instance,
                connection,
                player,
                volume: 0.6,
                bound: now,
                recording: false,
                playing: '',
                notice: '',
                listeners: new Map(),
                writes: new Set()
            };
            connection.subscribe(player);
            active.set(guild, s);
            player.on(AudioPlayerStatus.Idle, () => {
                s.playing = '';
            });
            player.on('error', () => {
                s.notice = '音訊播放失敗';
            });
            connection.on(VoiceConnectionStatus.Disconnected, () => {
                void finish(s, '語音連線中斷，已停止錄音。').catch(console.error);
            });
            s.timer = setInterval(
                () => tick(s).catch(() => finish(s, '場次連線異常，已停止錄音。').catch(console.error)),
                1800
            );
            s.timer.unref();
        } catch (error) {
            connection?.destroy();
            await c.live.deleteOne({ _id: guild, instance });
            throw error;
        }
        return '已連結場次，可從網頁播放音樂。';
    }
    async function handle(i) {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            check(i.inGuild(), 400, '請在伺服器使用');
            const action = i.options.getSubcommand();
            if (action === 'bind') return await i.editReply(await bind(i));
            const s = active.get(i.guildId);
            check(s && !s.closing, 404, '目前沒有已連結的場次');
            let reply;
            switch (action) {
                case 'record':
                    check(
                        i.user.id === s.gm && i.member.voice.channelId === s.channel.id,
                        403,
                        '請由已配對的 GM 在語音頻道開始錄音'
                    );
                    check(!s.recording && !s.starting, 409, '錄音已開始');
                    s.starting = true;
                    try {
                        await s.channel.send(
                            '本場開始錄音。使用 /campaign consent 同意收錄你的發言、雲端轉錄及產生回顧；可隨時 /campaign withdraw。'
                        );
                    } finally {
                        s.starting = false;
                    }
                    check(!s.closing, 409, '場次已結束');
                    s.epoch = performance.now();
                    s.recording = true;
                    reply = '等待參與者逐一同意。';
                    break;
                case 'consent':
                    check(s.recording, 409, '錄音尚未開始');
                    subscribe(s, i.member);
                    reply = '已開始收錄你的語音。';
                    break;
                case 'withdraw':
                    unsubscribe(s, i.user.id);
                    reply = '已停止收錄你的語音。';
                    break;
                case 'end':
                    check(i.user.id === s.gm, 403, '請由已配對的 GM 結束場次');
                    await finish(s, '場次結束，已停止錄音與配樂。');
                    reply = '錄音已送回場次。';
                    break;
                default:
                    reply = s.recording
                        ? '錄音中，已同意 ' + s.listeners.size + ' 人。'
                        : '語音已連接，錄音尚未開始。';
            }
            await i.editReply(reply);
        } catch (error) {
            await i.editReply(error.status ? error.message : '操作失敗，請確認語音權限及媒體服務。');
        }
    }
    function voiceChange(before, after) {
        const s = active.get(before.guild.id);
        if (!s || before.channelId !== s.channel.id || after.channelId === s.channel.id) return;
        if (before.id === before.guild.client.user.id) {
            void finish(s, 'Bot 已離開綁定頻道，錄音和配樂已停止。').catch(console.error);
        } else unsubscribe(s, before.id);
    }
    return {
        handle,
        voiceChange,
        shutdown: () => Promise.allSettled([...active.values()].map((s) => finish(s)))
    };
}
module.exports = { command, runtime, wavHeader, SpeakerTrack };
