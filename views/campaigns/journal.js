(function journal() {
    'use strict';
    const $ = (s) => document.querySelector(s);
    const app = $('#app'),
        modal = $('#modal');
    const esc = (v) =>
        String(v ?? '').replaceAll(
            /[&<>"']/g,
            (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[x]
        );
    const button = (label, action, id = '', cls = '') =>
        `<button type="button" class="${cls}" data-act="${action}" data-id="${esc(id)}">${esc(label)}</button>`;
    const input = (label, name, value = '', req = true, type = 'text') =>
        `<label>${esc(label)}<input type="${type}" name="${name}" value="${esc(value)}" ${req ? 'required' : ''}></label>`;
    const area = (label, name, value = '') =>
        `<label>${esc(label)}<textarea name="${name}">${esc(value)}</textarea></label>`;
    const checked = (label, name, on = false, value = '1') =>
        `<label class="check"><input type="checkbox" name="${name}" value="${esc(value)}" ${on ? 'checked' : ''}>${esc(label)}</label>`;
    const select = (label, name, values, current) =>
        `<label>${esc(label)}<select name="${name}">${values
            .map((v) => {
                const [id, title] = Array.isArray(v) ? v : [v, v];
                return `<option value="${esc(id)}" ${id === current ? 'selected' : ''}>${esc(title)}</option>`;
            })
            .join('')}</select></label>`;
    const covers = [
        ['atlas', '隱者'],
        ['night', '月夜'],
        ['ember', '高塔'],
        ['forest', '繁林']
    ];
    const dateText = (d) => esc(d || '');
    const art = (name) => `<img src="/campaigns/cover/${encodeURIComponent(name || 'atlas')}" alt="">`;
    const hero = (title, subtitle, cover = 'atlas', actions = '') =>
        `<section class="hero"><div class="intro"><h1>${esc(title)}</h1><p>${esc(subtitle)}</p>${actions}</div><div class="art">${art(cover)}</div></section>`;
    const clock = (ms) => new Date(ms || 0).toISOString().slice(11, 19);
    const stateNames = {
        uploaded: '等待轉檔',
        preparing: '轉檔中',
        ready: '待轉錄',
        queued: '已排隊',
        working: '轉錄中',
        done: '完成',
        failed: '失敗',
        expired: '音檔已到期',
        caption: '已匯入字幕',
        writing: '撰寫中',
        waiting: '等待其餘音軌完成'
    };
    let me,
        group,
        scene,
        groups = [],
        cues = [],
        tracks = [],
        page = 0,
        version = 0,
        modalSave,
        filter = '全部',
        timer,
        search = '';
    let token = sessionStorage.getItem('journal-token') || localStorage.getItem('jwtToken');
    const base = () => `/groups/${group._id}`;
    const at = () => `${base()}/sessions/${scene._id}`;
    function notify(message) {
        clearTimeout(timer);
        const el = $('#message');
        el.textContent = message;
        el.hidden = false;
        timer = setTimeout(() => (el.hidden = true), 6500);
    }
    async function api(url, body, options = {}) {
        const headers = {};
        if (token) headers.Authorization = 'Bearer ' + token;
        let payload;
        if (body instanceof File) {
            headers['Content-Type'] = 'application/octet-stream';
            payload = body;
        } else if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            payload = JSON.stringify(body);
        }
        const response = await fetch('/campaigns/api' + url, {
            method: body === undefined ? 'GET' : 'POST',
            headers,
            body: payload,
            ...options
        });
        if (!response.ok) {
            if (response.status === 401) {
                clearLogin();
                loginPage();
            }
            const problem = await response.json().catch(() => ({}));
            throw new Error(problem.error || '操作失敗');
        }
        return response.status === 204 ||
            !response.headers.get('content-type')?.includes('application/json')
            ? null
            : response.json();
    }
    function clearLogin() {
        token = null;
        me = null;
        sessionStorage.removeItem('journal-token');
        localStorage.removeItem('jwtToken');
        $('#account').textContent = '';
    }
    function loginPage() {
        app.innerHTML =
            hero('跑團手帳', '把每次冒險收進同一本團誌。') +
            `<div class="panel login"><h2>登入手帳</h2><form id="login">${input('HKTRPG 帳號', 'username')}${input('密碼', 'password', '', true, 'password')}<button class="primary">登入</button></form><p class="sub">使用角色卡帳號。新玩家可在 HKTRPG Bot 私訊使用 <code>.admin account 帳號 密碼</code> 建立帳號。</p></div>`;
        $('#login').addEventListener('submit', async (e) => {
            e.preventDefault();
            const form = e.currentTarget,
                submit = form.querySelector('button');
            submit.disabled = true;
            try {
                const credentials = new FormData(form);
                const data = await new Promise((resolve, reject) => {
                    if (typeof window.io !== 'function') return reject(new Error('登入服務未就緒'));
                    const socket = window.io({ forceNew: true });
                    const timeout = setTimeout(() => finish(new Error('登入逾時')), 18_000);
                    function finish(err, result) {
                        clearTimeout(timeout);
                        socket.disconnect();
                        if (err) reject(err);
                        else resolve(result);
                    }
                    socket.once('connect_error', () => finish(new Error('無法連接登入服務')));
                    socket.once('getListInfo', (v) => finish(null, v));
                    socket.emit('getListInfo', {
                        userName: credentials.get('username'),
                        userPassword: credentials.get('password')
                    });
                });
                if (!data?.token) throw new Error(data?.error || '帳號或密碼錯誤');
                token = data.token;
                sessionStorage.setItem('journal-token', token);
                form.reset();
                await render();
            } catch (error) {
                notify(error.message);
            } finally {
                submit.disabled = false;
            }
        });
    }
    function dialog(title, fields, save, label = '儲存') {
        $('#dialog-title').textContent = title;
        $('#fields').innerHTML = fields;
        $('#editor button[type=submit]').textContent = label;
        modalSave = save;
        modal.showModal();
    }
    function shelf() {
        const matching = groups.filter(
            (g) =>
                (filter === '全部' || g.status === filter) &&
                (!search ||
                    [g.name, g.system, ...g.characters]
                        .join(' ')
                        .toLowerCase()
                        .includes(search.toLowerCase()))
        );
        $('#shelf').innerHTML =
            matching.length > 0
                ? matching
                      .map(
                          (g) =>
                              `<a class="card" href="#/g/${esc(g._id)}"><div class="cover">${art(g.cover)}</div><div class="card-body"><span class="tag">${esc(g.status)}</span><h3>${esc(g.name)}</h3><p>${esc([g.system, g.gm ? 'GM' : null, ...g.characters].filter(Boolean).join(' · '))}</p><p class="sub">${g.latest ? dateText(g.latest.date) + ' · ' + esc(g.latest.title) : '尚無場次'}</p></div></a>`
                      )
                      .join('')
                : '<div class="empty">沒有符合的團。</div>';
    }
    function home() {
        app.innerHTML =
            hero(
                '我的團',
                groups.length > 0
                    ? `共 ${groups.length} 個團，${groups.filter((g) => g.status === '進行中').length} 個正在進行。`
                    : '建立第一個團，記下你的角色和第一場冒險。',
                'atlas',
                button('＋ 建立新團', 'new-group', '', 'primary') + ' ' + button('加入團', 'join')
            ) +
            `<div class="sectionhead"><h2>團誌收藏</h2><div class="chips"><input id="search" aria-label="搜尋團或角色" placeholder="搜尋團或角色" value="${esc(search)}"><select id="filter" aria-label="團狀態">${['全部', '進行中', '暫停', '完結'].map((x) => `<option ${x === filter ? 'selected' : ''}>${x}</option>`).join('')}</select></div></div><div class="grid" id="shelf"></div>`;
        shelf();
        $('#search').addEventListener('input', (e) => {
            search = e.target.value;
            shelf();
        });
        $('#filter').addEventListener('change', (e) => {
            filter = e.target.value;
            shelf();
        });
    }
    function groupPage() {
        const g = group;
        app.innerHTML =
            `<div class="crumb"><a href="#/">我的團</a> ／ ${esc(g.name)}</div>` +
            hero(
                g.name,
                [g.system, g.status].filter(Boolean).join(' · '),
                g.cover,
                g.gm
                    ? button('＋ 新場次', 'new-session', '', 'primary') + ' ' + button('邀請團員', 'invite')
                    : ''
            ) +
            `<div class="strip actions">${g.gm ? button('團設定', 'settings') : ''} ${g.public ? `<a class="btn" href="/campaigns/share/${g._id}">公開展示頁 ↗</a>` : ''} ${button('加入我的角色', 'character')}</div><div class="cols"><section><div class="sectionhead"><h2>場次時間線</h2></div><div class="timeline">${g.sessions.map((s) => `<a class="entry" href="#/g/${g._id}/s/${s._id}"><time>${dateText(s.date)}</time><h3>${esc(s.title)}</h3></a>`).join('') || '<div class="empty">新增場次後，團錄會按日期排列在這裡。</div>'}</div></section><section><div class="sectionhead"><h2>團中角色</h2></div><div class="panel">${g.characters.map((c) => `<div class="listrow"><h3>${esc(c.name)}</h3><p class="prose">${esc(c.bio)}</p>${c.mine ? button('編輯我的角色', 'edit-character', c._id, 'mini') : ''} ${g.gm && c.canPublish ? button(c.shared ? '撤回角色展示' : '加入公開展示', 'share-character', c._id, 'mini') : ''}</div>`).join('') || '尚未加入角色。'}</div></section></div>`;
    }
    function publicPage(g) {
        app.innerHTML =
            hero(g.name, [g.system, g.status].filter(Boolean).join(' · '), g.cover) +
            `<div class="cols"><section><h2>公開團錄</h2>${g.sessions.map((s) => `<article class="panel public-recap"><time>${dateText(s.date)}</time><h3>${esc(s.title)}</h3><p class="prose">${esc(s.recap)}</p></article>`).join('') || '<p>尚無公開回顧。</p>'}</section><section><h2>登場角色</h2>${g.characters.map((c) => `<article class="panel public-recap"><h3>${esc(c.name)}</h3><p class="prose">${esc(c.bio)}</p></article>`).join('') || '<p>尚無公開角色。</p>'}</section></div>`;
    }
    function scenePage() {
        const s = scene,
            g = group;
        const ready = s.media.filter((m) => m.state === 'ready');
        const cost = Math.ceil(ready.reduce((n, m) => n + m.duration, 0) / 6000) / 10;
        app.innerHTML = `<div class="crumb"><a href="#/">我的團</a> ／ <a href="#/g/${g._id}">${esc(g.name)}</a> ／ 場次</div><div class="sectionhead"><div><p class="sub">${dateText(s.date)} · ${esc(s.locale)}</p><h1>${esc(s.title)}</h1></div>${button('重新整理', 'refresh')}</div><p class="sub">出席角色　${esc(
            g.characters
                .filter((c) => s.attendees.includes(c._id))
                .map((c) => c.name)
                .join('、') || '尚未登記'
        )}</p>
    <div class="panel"><h2>劇情回顧</h2><p class="prose">${esc(s.published || '尚未發布回顧。')}</p>${g.gm ? `<div class="actions">${button('編輯團錄', 'edit-recap', '', 'primary')} ${button('從逐字稿產生回顧', 'generate')} ${s.publicRecap ? button('撤回公開回顧', 'unshare') : ''}</div><p class="sub">${esc(stateNames[s.recapState] || '')} ${esc(s.recapError || '')}</p>` : ''}</div>
    <details><summary>我的私人筆記</summary><p class="prose">${esc(s.note || '只有你能閱讀這段筆記。')}</p>${button('寫筆記', 'note')}</details>
    <details open><summary>錄音與逐字稿</summary>${g.gm ? `<div class="actions">${button('配對 Discord', 'pair')} ${button('匯入 Craig 檔案', 'import')} ${ready.length > 0 && g.pilot ? button('轉錄 ' + cost + ' 音軌分鐘', 'transcribe') : ''}</div>` : ''}
    <p class="sub">${s.live ? (s.live.recording ? 'Discord 錄音中' : 'Discord 語音已連接') : 'Discord 未連接'} ${esc(s.live?.notice || '')}</p>
    ${s.media
        .map(
            (
                m
            ) => `<div class="listrow"><strong>${esc(m.speaker)}</strong> · ${esc(m.name)} <span class="tag">${esc(stateNames[m.state] || m.state)}</span> ${g.gm ? button('對應角色', 'speaker', m._id, 'mini') : ''}
    ${m.duration && m.state !== 'expired' ? button('回聽', 'listen', m._id, 'mini') + ' ' + `<a class="btn mini" href="/campaigns/api/media/${m._id}/audio" download="${esc(m.name)}.flac">下載</a>` : ''}
    ${m.state === 'failed' ? esc(m.error) + (g.gm && m.pending == null ? button('重試', 'retry', m._id, 'mini') : '') : ''}</div>`
        )
        .join('')}
    <audio controls id="replay" hidden></audio><div id="cues"></div></details>
    ${g.gm ? `<details><summary>場景配樂</summary><div class="score">${input('時代', 'era', '1920年代')}${input('氛圍', 'mood', '懸疑')}${select('緊張度', 'tension', ['1', '2', '3', '4', '5'], '2')}</div><div class="actions">${button('按場景播放', 'scene-play', '', 'primary') + button('查看曲目', 'match')}${button('上傳配樂', 'upload-song')}</div><div id="songs"></div><div class="actions">${button('暫停', 'pause')}${button('繼續', 'resume')}${button('停止', 'stop')}<label>音量 <input id="volume" type="range" min="0" max="100" value="60"></label></div></details>` : ''}`;
        if (g.gm)
            $('#volume').addEventListener('change', (e) =>
                callPlayer('volume', { volume: Number(e.target.value) }).catch((error) =>
                    notify(error.message)
                )
            );
        showCues();
    }
    function audioForCue(cue) {
        const source = scene.media.find((m) => m._id === cue.media);
        const files = scene.media.filter(
            (m) =>
                m.duration &&
                m.state !== 'expired' &&
                cue.start >= m.offset &&
                cue.start < m.offset + m.duration
        );
        return (
            files.find((m) => m._id === (source?.linkedAudio || cue.media)) ||
            files.find((m) => m.speaker === cue.speaker) ||
            (files.length === 1 ? files[0] : undefined)
        );
    }
    function showCues() {
        $('#cues').innerHTML =
            '<div class="sectionhead"><h3>逐字稿</h3></div>' +
            cues
                .map(
                    (c, i) =>
                        `<div class="cue"><time>${clock(c.start)}</time><strong>${esc(c.speaker)}</strong><span>${esc(c.text)}</span>${audioForCue(c) ? button('▶', 'seek', String(i), 'mini') : ''} ${group.gm ? button('校正', 'edit-cue', String(i), 'mini') : ''}</div>`
                )
                .join('') +
            (cues.length === 0 ? '<p class="sub">本頁沒有發言。</p>' : '') +
            `<div class="actions">${page ? button('上一頁', 'prev') : ''}${cues.length === 100 ? button('下一頁', 'next') : ''}</div>`;
    }
    async function render() {
        const turn = ++version;
        app.setAttribute('aria-busy', 'true');
        try {
            const pub = /^\/campaigns\/share\/([^/]+)/.exec(location.pathname);
            if (pub) {
                publicPage(await api('/public/' + encodeURIComponent(pub[1])));
                return;
            }
            if (!token) {
                loginPage();
                return;
            }
            if (!me) me = await api('/me');
            $('#account').innerHTML = button(me.name + ' · 登出', 'logout', '', 'mini');
            const route = location.hash.slice(1).split('/').filter(Boolean);
            if (route[0] === 'join' && route[1]) {
                const data = await api('/join', { code: route[1] });
                location.hash = '/g/' + data.id;
                return;
            }
            if (route[0] !== 'g') {
                groups = await api('/groups');
                if (turn === version) home();
                return;
            }
            const nextGroup = await api('/groups/' + encodeURIComponent(route[1]));
            if (turn !== version) return;
            group = nextGroup;
            if (route[2] !== 's') {
                groupPage();
                return;
            }
            const prefix = base() + '/sessions/' + encodeURIComponent(route[3]);
            if (scene?._id !== route[3]) page = 0;
            const [nextScene, nextCues] = await Promise.all([
                api(prefix),
                api(prefix + '/cues?offset=' + page * 100)
            ]);
            if (turn === version) {
                scene = nextScene;
                cues = nextCues;
                scenePage();
            }
        } catch (error) {
            if (turn === version) {
                if (token || location.pathname.includes('/share/'))
                    app.innerHTML = `<div class="empty">${esc(error.message)} <a href="/campaigns">返回手帳</a></div>`;
                notify(error.message);
            }
        } finally {
            if (turn === version) app.setAttribute('aria-busy', 'false');
        }
    }
    async function callPlayer(action, extra = {}) {
        await api(at() + '/player', { action, ...extra });
        notify('播放指令已送出');
    }
    function listen(id, ms = 0) {
        const audio = $('#replay');
        audio.hidden = false;
        audio.src = '/campaigns/api/media/' + encodeURIComponent(id) + '/audio';
        audio.currentTime = ms / 1000;
        audio.play().catch(() => notify('請按播放器開始回聽'));
    }
    async function action(name, id) {
        const post = (path, data = {}) => api(at() + path, data);
        switch (name) {
            case 'refresh':
                return render();
            case 'logout':
                await api('/logout', {});
                clearLogin();
                location.hash = '/';
                return render();
            case 'new-group':
                return dialog(
                    '建立新團',
                    input('團名', 'name') +
                        input('遊戲系統', 'system', '', false) +
                        select('團誌封面', 'cover', covers),
                    async (f) => {
                        const g = await api('/groups', Object.fromEntries(f));
                        location.hash = '/g/' + g.id;
                    }
                );
            case 'join':
                return dialog(
                    '加入團',
                    input('邀請碼', 'code'),
                    async (f) => {
                        const g = await api('/join', { code: f.get('code').split('/').pop() });
                        location.hash = '/g/' + g.id;
                    },
                    '加入'
                );
            case 'settings':
                return dialog(
                    '團設定',
                    input('團名', 'name', group.name) +
                        input('遊戲系統', 'system', group.system, false) +
                        select('封面', 'cover', covers, group.cover) +
                        select('狀態', 'status', ['進行中', '暫停', '完結'], group.status) +
                        checked('啟用公開展示頁', 'public', group.public),
                    async (f) =>
                        api(base() + '/settings', { ...Object.fromEntries(f), public: f.has('public') })
                );
            case 'invite': {
                const { code } = await api(base() + '/invite', {});
                return dialog(
                    '邀請團員',
                    input('邀請連結（七天內有效）', 'link', location.origin + '/campaigns#/join/' + code),
                    () => {},
                    '完成'
                );
            }
            case 'character':
                return dialog(
                    '加入我的角色',
                    select('連結既有角色卡', 'card', [
                        ['', '自行填寫'],
                        ...me.cards.map((c) => [c._id, c.name])
                    ]) +
                        input('角色名（連卡可留空）', 'name', '', false) +
                        area('團內角色簡介', 'bio') +
                        checked('允許 GM 公開這段角色簡介', 'canPublish'),
                    (f) =>
                        api(base() + '/characters', {
                            ...Object.fromEntries(f),
                            canPublish: f.has('canPublish')
                        })
                );
            case 'share-character':
                await api(base() + '/characters/' + id + '/share', {
                    shared: !group.characters.find((c) => c._id === id).shared
                });
                return render();
            case 'edit-character': {
                const c = group.characters.find((c) => c._id === id);
                return dialog(
                    '編輯我的角色',
                    input('角色名', 'name', c.name) +
                        area('團內角色簡介', 'bio', c.bio) +
                        checked('允許 GM 公開這段角色簡介', 'canPublish', c.canPublish),
                    (f) =>
                        api(base() + '/characters/' + id + '/edit', {
                            ...Object.fromEntries(f),
                            canPublish: f.has('canPublish')
                        })
                );
            }
            case 'new-session':
                return dialog(
                    '新增場次',
                    input('場次標題', 'title') +
                        input(
                            '日期',
                            'date',
                            new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
                                .toISOString()
                                .slice(0, 10),
                            true,
                            'date'
                        ) +
                        select('轉錄語言', 'locale', [
                            ['zh-HK', '香港粵語'],
                            ['zh-TW', '台灣華語']
                        ]) +
                        group.characters
                            .map((c) => checked('出席 · ' + c.name, 'attendees', false, c._id))
                            .join(''),
                    async (f) => {
                        const s = await api(base() + '/sessions', {
                            ...Object.fromEntries(f),
                            attendees: f.getAll('attendees')
                        });
                        location.hash = '/g/' + group._id + '/s/' + s.id;
                    }
                );
            case 'edit-recap':
                return dialog(
                    '編輯劇情回顧',
                    area('回顧草稿', 'draft', scene.draft) +
                        (scene.suggested && scene.suggested !== scene.draft
                            ? `<details><summary>模型建議稿</summary><p class="prose">${esc(scene.suggested)}</p></details>`
                            : '') +
                        checked('發布給團員', 'publish') +
                        checked('同時加入公開展示頁', 'public', scene.publicRecap),
                    (f) =>
                        post('/recap', {
                            draft: f.get('draft'),
                            publish: f.has('publish') || f.has('public'),
                            public: f.has('public')
                        })
                );
            case 'unshare':
                await post('/recap', { draft: scene.draft, unshare: true });
                return render();
            case 'note':
                return dialog('私人筆記', area('只有你能閱讀', 'text', scene.note), (f) =>
                    post('/note', Object.fromEntries(f))
                );
            case 'pair': {
                const { code } = await post('/pair');
                return dialog(
                    '配對 Discord',
                    input('在語音頻道使用（十分鐘內有效）', 'command', '/campaign bind code:' + code),
                    () => {},
                    '完成'
                );
            }
            case 'import':
                return dialog(
                    '匯入團錄',
                    `<label>Craig 壓縮檔、音檔或字幕<input type="file" name="file" accept=".zip,.wav,.flac,.m4a,.aac,.ogg,.opus,.mp3,.srt,.vtt" required multiple></label>` +
                        input('發言者（多軌留空以採用檔名）', 'speaker', '', false) +
                        checked('我已取得發言者同意匯入，並同意測試團以雲端文字模型整理回顧', 'consent'),
                    async (f) => {
                        if (!f.has('consent')) throw new Error('請先確認發言者同意');
                        for (const file of f.getAll('file'))
                            await api(
                                at() +
                                    '/import?' +
                                    new URLSearchParams({ name: file.name, speaker: f.get('speaker') }),
                                file
                            );
                    },
                    '匯入'
                );
            case 'speaker': {
                const media = scene.media.find((m) => m._id === id);
                const audio = scene.media.filter((m) => m.duration && m.state !== 'expired');
                return dialog(
                    '對應發言者',
                    input('玩家或角色名', 'speaker', media.speaker) +
                        (media.state === 'caption'
                            ? select(
                                  '字幕回聽音軌',
                                  'linkedAudio',
                                  [['', '自動對應'], ...audio.map((m) => [m._id, m.name])],
                                  media.linkedAudio
                              )
                            : ''),
                    (f) => post('/speaker/' + id, Object.fromEntries(f))
                );
            }
            case 'transcribe': {
                const selected = scene.media.filter((m) => m.state === 'ready');
                return dialog(
                    '送往 Azure Speech',
                    selected
                        .map((m) =>
                            checked(
                                `${m.speaker} · ${(m.duration / 60_000).toFixed(2)} 音軌分鐘`,
                                'track',
                                true,
                                m._id
                            )
                        )
                        .join(''),
                    (f) => post('/transcribe', { ids: f.getAll('track') }),
                    '確認轉錄'
                );
            }
            case 'generate':
                await post('/generate');
                notify('回顧已排隊，稍後重新整理可校稿。');
                return render();
            case 'retry':
                await post('/retry/' + id);
                return render();
            case 'edit-cue': {
                const c = cues[Number(id)];
                return dialog(
                    '校正發言',
                    input('發言者', 'speaker', c.speaker) + area('文字', 'text', c.text),
                    (f) => post('/cues/' + encodeURIComponent(c._id), Object.fromEntries(f))
                );
            }
            case 'listen':
                return listen(id);
            case 'seek': {
                const c = cues[Number(id)],
                    m = audioForCue(c);
                if (m) return listen(m._id, Math.max(0, c.start - m.offset));
                return;
            }
            case 'prev':
            case 'next':
                page += name === 'prev' ? -1 : 1;
                cues = await api(at() + '/cues?offset=' + page * 100);
                return showCues();
            case 'scene-play':
            case 'match': {
                const fields = Object.fromEntries(
                    ['era', 'mood', 'tension'].map((k) => [
                        k,
                        app.querySelector('[name="' + k + '"]').value
                    ])
                );
                tracks = await api(base() + '/music?' + new URLSearchParams(fields));
                if (name === 'scene-play' && tracks[0]?.exact) {
                    await callPlayer('play', { track: tracks[0]._id });
                }
                $('#songs').innerHTML =
                    `<p class="sub">${tracks.some((t) => t.exact) ? '符合場景的曲目排在最前。' : '沒有完全相符的曲目，以下按接近程度排列。'}</p>` +
                    tracks
                        .map(
                            (t) =>
                                `<div class="listrow">${button('播放', 'play', t._id, 'mini')} <strong>${esc(t.title)}</strong> · ${esc(t.era)} ／ ${esc(t.mood)} ／ ${esc(t.tension)}</div>`
                        )
                        .join('');
                return;
            }
            case 'upload-song':
                return dialog(
                    '上傳團用配樂',
                    '<label>音檔<input type="file" name="file" accept="audio/*" required></label>' +
                        input('曲名', 'title') +
                        input('時代', 'era') +
                        input('氛圍', 'mood') +
                        select('緊張度', 'tension', ['1', '2', '3', '4', '5']) +
                        checked('我有權在團中播放這首配樂', 'rights'),
                    async (f) => {
                        if (!f.has('rights')) throw new Error('請確認音樂授權');
                        const file = f.get('file');
                        f.delete('file');
                        f.delete('rights');
                        f.set('name', file.name);
                        await api(base() + '/music?' + new URLSearchParams(f), file);
                    }
                );
            case 'play':
                return callPlayer('play', { track: id });
            case 'pause':
            case 'resume':
            case 'stop':
                return callPlayer(name);
        }
    }
    document.addEventListener('click', async (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.hasAttribute('data-close')) {
            modal.close();
            return;
        }
        if (!b.dataset.act) return;
        b.disabled = true;
        try {
            await action(b.dataset.act, b.dataset.id);
        } catch (error) {
            notify(error.message);
        } finally {
            b.disabled = false;
        }
    });
    $('#editor').addEventListener('submit', async (e) => {
        e.preventDefault();
        const b = e.submitter;
        b.disabled = true;
        try {
            await modalSave(new FormData(e.currentTarget));
            modal.close();
            await render();
        } catch (error) {
            notify(error.message);
            $('#fields .form-error')?.remove();
            const p = document.createElement('p');
            p.className = 'form-error';
            p.setAttribute('role', 'alert');
            p.textContent = error.message;
            $('#fields').append(p);
        } finally {
            b.disabled = false;
        }
    });
    window.addEventListener('hashchange', render);
    render();
})();
