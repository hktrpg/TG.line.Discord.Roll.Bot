import { labelText } from './locale.mjs';
import { $, api, wait, download, toast } from './ui.mjs';
import { blob } from './scene.mjs';
const prefix = 'theater/rooms';
const store = 'hktrpg-theater-room-1';

export function initShare(getScene, renderStill) {
    const baseFrame = document.createElement('canvas');
    baseFrame.width = 1280;
    baseFrame.height = 720;
    let room,
        revision,
        captured,
        busy = false,
        pending,
        sent = false;
    try {
        const r = JSON.parse(sessionStorage.getItem(store));
        if (new Date(r?.expires) > new Date()) room = r;
    } catch {}
    const say = (t) => ($('shareStatus').textContent = t);
    function controls() {
        for (const id of ['pair', 'publish', 'endRoom', 'refresh', 'target']) $(id).disabled = busy;
        $('send').disabled = busy || (!pending && (!$('target').value || sent));
        $('send').textContent = pending ? labelText('查詢傳送結果') : labelText('傳送此圖');
    }
    function invitation() {
        $('invitation').hidden = !room;
        $('link').value = room ? location.origin + '/theater#watch=' + room.id : '';
        try {
            if (room) sessionStorage.setItem(store, JSON.stringify(room));
            else sessionStorage.removeItem(store);
        } catch {}
    }
    const post = (body) => ({ method: 'POST', body });
    const owner = (url, opts = {}) =>
        api(prefix + '/' + room.id + '/' + url, {
            ...opts,
            headers: { Authorization: 'Bearer ' + room.key },
        });
    async function ensure() {
        if (!room || Date.parse(room.expires) <= Date.now()) {
            room = await api(prefix, post());
            revision = 0;
            invitation();
        }
    }
    async function task(cb) {
        if (busy) return;
        busy = true;
        controls();
        say('');
        try {
            await cb();
        } catch (error) {
            say(error.message);
        } finally {
            busy = false;
            controls();
        }
    }
    $('sharing').addEventListener('click', () => {
        if (busy) {
            $('share').showModal();
            return;
        }
        captured = getScene();
        renderStill(baseFrame, { ...captured, particle: 'none' });
        $('snapshot').getContext('2d').drawImage($('stage'), 0, 0);
        $('channels').open = false;
        $('pairCode').hidden = true;
        if (room && Date.parse(room.expires) <= Date.now()) {
            room = null;
            pending = null;
        }
        sent = false;
        invitation();
        $('share').showModal();
        task(async () => {
            if (room) {
                try {
                    ({ revision } = await api(prefix + '/' + room.id));
                } catch (error) {
                    if (error.status === 404) {
                        room = null;
                        pending = null;
                        invitation();
                    }
                    throw error;
                }
            }
            if (pending) say(labelText('上次傳送仍待確認，請先查詢結果。'));
        });
    });
    async function publishFrame() {
        await ensure();
        const { name, seconds, particle, transition } = captured;
        const params = new URLSearchParams({ revision, name, seconds, particle, transition });
        const result = await owner('publish?' + params, post(await blob(baseFrame)));
        revision = result.revision;
        return labelText('已發佈第 ') + revision + labelText(' 幕。');
    }
    $('publish').addEventListener('click', () => task(async () => say(await publishFrame())));
    $('endRoom').addEventListener('click', () =>
        task(async () => {
            if (!confirm(labelText('關閉後玩家連結和頻道配對將失效。確定關閉？'))) return;
            await owner('close', post());
            room = null;
            pending = null;
            $('target').replaceChildren();
            $('pairCode').hidden = true;
            invitation();
            say(labelText('劇場已關閉。'));
        }),
    );
    $('copyLink').addEventListener('click', () =>
        task(async () => {
            try {
                await navigator.clipboard.writeText($('link').value);
                say(labelText('已複製玩家連結。'));
            } catch {
                $('link').select();
                say(labelText('請複製已選取的連結。'));
            }
        }),
    );
    $('png').addEventListener('click', () =>
        task(async () => download(await blob($('snapshot'), 'image/png'), captured.name + '.png')),
    );
    async function targets() {
        const selected = $('target').value;
        $('target').replaceChildren(new Option(labelText('請選擇頻道'), ''));
        if (!room) return;
        const list = await owner('targets');
        for (const t of list) $('target').add(new Option(t.platform + ' · ' + t.label, t.key));
        if (list.some((t) => t.key === selected)) $('target').value = selected;
    }
    $('channels').addEventListener('toggle', () => {
        if ($('channels').open) task(targets);
    });
    $('pair').addEventListener('click', () =>
        task(async () => {
            await ensure();
            const data = await owner('pair', post());
            $('pairCode').hidden = false;
            $('pairCode').value = '.admin theater ' + data.pair;
            $('pairCode').select();
            say(labelText('請在 5 分鐘內貼到目的頻道，配對後刷新頻道。'));
        }),
    );
    $('refresh').addEventListener('click', () => task(targets));
    $('target').addEventListener('change', () => {
        sent = false;
        controls();
    });
    $('send').addEventListener('click', () =>
        task(async () => {
            if (!pending) {
                const image = await blob($('snapshot'));
                pending = crypto.randomUUID();
                say(labelText('正在提交…'));
                try {
                    await owner('send/' + $('target').value + '/' + pending, post(image));
                } catch (error) {
                    if (error.status && error.status < 500) pending = null;
                    throw error;
                }
            }
            for (let i = 0; i < 40; i++) {
                say(labelText('等待平台確認…'));
                await wait(1800);
                let data;
                try {
                    data = await owner('status/' + pending);
                } catch (error) {
                    if (error.status === 404) {
                        pending = null;
                        sent = true;
                        throw new Error(labelText('找不到紀錄，請先查看頻道再決定是否重送。'));
                    }
                    throw error;
                }
                if (['sent', 'failed', 'unknown'].includes(data.state)) {
                    sent = data.state !== 'failed';
                    pending = null;
                    say(labelText(data.reason));
                    return;
                }
            }
            say(labelText('等待逾時，請查詢傳送結果。'));
        }),
    );
    return async function publishCue() {
        if (busy) throw new Error(labelText('請等上次操作完成。'));
        if (!room || Date.parse(room.expires) <= Date.now() || revision === undefined) {
            $('sharing').click();
            return;
        }
        busy = true;
        controls();
        try {
            captured = getScene();
            renderStill(baseFrame, { ...captured, particle: 'none' });
            toast(await publishFrame());
        } catch (error) {
            if ([403, 409].includes(error.status)) revision = undefined;
            throw error;
        } finally {
            busy = false;
            controls();
        }
    };
}
