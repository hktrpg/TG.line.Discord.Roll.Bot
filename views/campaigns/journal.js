(function journal() {
    'use strict';
    const $ = (s) => document.querySelector(s);
    const app = $('#app'),
        modal = $('#modal');
    const illustrationRanges = { all: [1, 100], general: [1, 34], coc: [35, 67], dnd: [68, 100] };
    const visitArtwork = new Map();
    const remainingArtwork = new Map();

    function campaignGenre(system) {
        const name = String(system ?? '')
            .normalize('NFKC')
            .toLowerCase();
        if (/\bcoc(?=\d|\b)|call\s+of\s+cthulhu|克[蘇苏][魯鲁]/u.test(name)) return 'coc';
        if (/\bd\s*(?:&|n)\s*d(?=\d|\b)|dungeons?\s*(?:&|and)\s*dragons?|[龍龙][與与]地下城/u.test(name))
            return 'dnd';
        return 'general';
    }

    function artworkFor(collection, genre, key) {
        const cacheKey = [collection, genre, key].join(':');
        if (visitArtwork.has(cacheKey)) return visitArtwork.get(cacheKey);
        const storageKey = 'journal-last-' + collection + '-' + genre;
        let pool = remainingArtwork.get(storageKey);
        if (!pool?.length) {
            const [first, last] = illustrationRanges[genre];
            pool = Array.from({ length: last - first + 1 }, (_, i) => first + i);
            remainingArtwork.set(storageKey, pool);
        }
        const previous = Number(sessionStorage.getItem(storageKey));
        const choices = pool.length === 1 ? pool : pool.filter((id) => id !== previous);
        const id = choices[Math.floor(Math.random() * choices.length)];
        pool.splice(pool.indexOf(id), 1);
        sessionStorage.setItem(storageKey, String(id));
        const url = `/campaigns/assets/${collection}/${String(id).padStart(3, '0')}.webp`;
        visitArtwork.set(cacheKey, url);
        return url;
    }

    document.documentElement.style.setProperty(
        '--journal-illustration',
        `url("${artworkFor('illustrations', 'all', 'journal')}")`
    );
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
    const rsvpLabels = { going: '可出席', maybe: '未確定', declined: '請假' };
    const sessionWhen = (s) =>
        dateText(s.date) + ' · ' + (s.startTime ? esc(s.startTime) + ' 香港時間' : '時間待定');
    const scheduleFields = (date, time = '') =>
        input('開團日期', 'date', date, true, 'date') +
        input('開團時間（香港時間，可留空）', 'startTime', time, false, 'time');
    const art = (name) => `<img src="/campaigns/cover/${encodeURIComponent(name || 'atlas')}" alt="">`;
    const coverClass = (name) => (covers.some(([key]) => key === name) ? name : 'atlas');
    function coverPicker(selected = 'atlas') {
        return `<fieldset class="picker"><legend>團誌封面</legend><div>${covers
            .map(
                ([value, title]) =>
                    `<label><input type="radio" name="cover" value="${value}" ${value === selected ? 'checked' : ''}><span class="swatch theme-${value}">${art(value)}</span><span>${esc(title)}</span></label>`
            )
            .join('')}</div></fieldset>`;
    }
    const statusTag = (status) =>
        `<span class="tag ${status === '進行中' ? 'active' : ''}">${esc(status)}</span>`;
    function hero(title, details, campaign, actions = '') {
        const groupCover = Boolean(campaign);
        const cover = campaign?.cover;
        if (campaign) {
            const banner = artworkFor(
                'illustrations',
                campaignGenre(campaign.system),
                campaign._id || location.pathname
            );
            document.documentElement.style.setProperty('--campaign-illustration', `url("${banner}")`);
        }
        return `<section class="hero ${groupCover ? 'bound theme-' + coverClass(cover) : 'landscape'}">
        <div class="intro"><h1>${esc(title)}</h1><p class="hero-meta">${details
            .filter(Boolean)
            .map((item) => `<span>${esc(item)}</span>`)
            .join('')}</p>
        ${actions ? `<div class="actions">${actions}</div>` : ''}</div>
        ${groupCover ? `<div class="book-art" aria-hidden="true"><div class="plate">${art(cover)}</div></div>` : ''}</section>`;
    }
    function sectionHead(title, action = '') {
        return `<div class="sectionhead"><h2>${esc(title)}</h2>${action}</div>`;
    }
    function copyField(title, name, value) {
        return `<label>${esc(title)}<span class="copy-field"><input type="text" name="${name}" value="${esc(value)}" readonly>${button('複製', 'copy', name)}</span></label>`;
    }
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
        page = 0,
        cueRequest = 0,
        version = 0,
        modalSave,
        filter = '全部',
        timer,
        search = '';
    let token = sessionStorage.getItem('journal-token') || localStorage.getItem('jwtToken');
    function notify(message) {
        clearTimeout(timer);
        const el = $('#message');
        el.textContent = message;
        el.hidden = false;
        timer = setTimeout(() => (el.hidden = true), 6500);
    }
    async function api(url, body, options = {}) {
        const headers = {};
        const requestToken = token;
        if (requestToken) headers.Authorization = 'Bearer ' + requestToken;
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
            if (response.status === 401 && requestToken === token) {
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
        ++version;
        token = null;
        me = null;
        group = null;
        scene = null;
        if (modal.open) modal.close();
        app.removeAttribute('aria-busy');
        app.inert = false;
        sessionStorage.removeItem('journal-token');
        localStorage.removeItem('jwtToken');
        $('#account').textContent = '';
    }
    function loginPage() {
        app.innerHTML = `<div class="signin"><section class="signin-art landscape"><div><h1>跑團手帳</h1><p>在團誌裡記下角色、場次與每一次冒險。</p></div></section>
            <section class="login"><h2>登入手帳</h2><form id="login">
            <label>HKTRPG 帳號<input name="username" required autocomplete="username" autocapitalize="none"></label>
            <label>密碼<input name="password" type="password" required autocomplete="current-password"></label>
            <button class="primary">登入</button></form><details class="help"><summary>第一次使用？</summary><p>在 HKTRPG Bot 私訊輸入 <code>.admin account 帳號 密碼</code> 建立角色卡帳號。</p></details></section></div>`;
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
        const submit = $('#editor button[type=submit]');
        submit.textContent = label;
        submit.disabled = false;
        modalSave = save;
        modal.showModal();
    }
    function card(g) {
        const link = '#/g/' + encodeURIComponent(g._id);
        const featured = g.next || g.latest;
        const poster = artworkFor('posters', campaignGenre(g.system), g._id);
        return `<article class="card theme-${coverClass(g.cover)}">
            <a class="folio-cover" href="${link}" aria-label="${esc(g.name)}"><img class="campaign-poster" width="800" height="1200" src="${poster}" alt="" loading="lazy" decoding="async">
                <span class="cover-role">${g.gm ? '主持人' : '玩家'}</span><span class="cover-system">${esc(g.system)}</span></a>
            <div class="card-body">${statusTag(g.status)}<h3><a href="${link}">${esc(g.name)}</a></h3>
            ${g.characters.length > 0 ? `<p class="sub">${esc(g.characters.join('、'))}</p>` : ''}</div>
            ${
                featured
                    ? `<a class="card-foot" href="${link}/s/${encodeURIComponent(featured._id)}"><span><small>${g.next ? '下次開團' : '最近場次'} · ${dateText(featured.date)}</small><b>${esc(featured.title)}</b></span><span aria-hidden="true">↗</span></a>`
                    : `<a class="card-foot" href="${link}"><span>開啟團誌</span><span aria-hidden="true">→</span></a>`
            }</article>`;
    }
    function shelf() {
        const term = search.trim().toLowerCase();
        const matching = groups.filter(
            (g) =>
                (filter === '全部' || g.status === filter) &&
                [g.name, g.system, ...g.characters].join(' ').toLowerCase().includes(term)
        );
        $('#shelf').innerHTML =
            matching.length > 0
                ? matching.map(card).join('')
                : `<div class="empty"><h3>${groups.length > 0 ? '找不到符合的團' : '還沒有團誌'}</h3>
            <p>${groups.length > 0 ? '試試其他團名、角色名或團狀態。' : '建立自己的團，或用 GM 給你的邀請碼加入。'}</p>
            ${groups.length > 0 ? button('清除篩選', 'reset-filter') : ''}</div>`;
        for (const b of document.querySelectorAll('[data-filter]'))
            b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
    }
    function home() {
        const active = groups.filter((g) => g.status === '進行中').length;
        const when = (g) => g.next.date + (g.next.startTime || '24:00') + g.next._id;
        const upcoming = groups.filter((g) => g.next).sort((a, b) => when(a).localeCompare(when(b)))[0];
        app.innerHTML =
            hero(
                '我的團',
                groups.length > 0 ? [`${groups.length} 個團誌`, `${active} 個進行中`] : [],
                undefined,
                button('＋ 建立新團', 'new-group', '', 'primary') + button('加入團', 'join')
            ) +
            (upcoming
                ? `<a class="upcoming" href="#/g/${encodeURIComponent(upcoming._id)}/s/${encodeURIComponent(upcoming.next._id)}">
                <span class="upcoming-label">下次開團</span><span><strong>${esc(upcoming.next.title)}</strong><small>${esc(upcoming.name)} · ${sessionWhen(upcoming.next)}</small></span><span aria-hidden="true">→</span></a>`
                : '') +
            `<section class="library">${sectionHead('團誌收藏', `<label class="search"><span aria-hidden="true"></span><input type="search" id="search" aria-label="搜尋團或角色" placeholder="搜尋團或角色" value="${esc(search)}"></label>`)}
            <div class="filters" role="group" aria-label="團狀態">${['全部', '進行中', '暫停', '完結']
                .map(
                    (s) =>
                        `<button type="button" data-filter="${s}" aria-pressed="${filter === s}">${s} <small>${s === '全部' ? groups.length : groups.filter((g) => g.status === s).length}</small></button>`
                )
                .join('')}</div>
            <div class="grid" id="shelf"></div></section>`;
        $('#search').addEventListener('input', (e) => {
            search = e.target.value;
            shelf();
        });
        shelf();
    }
    function timelineEntry(g, s) {
        const date = (s.date || '').split('-');
        return `<a class="entry" href="#/g/${encodeURIComponent(g._id)}/s/${encodeURIComponent(s._id)}"><time datetime="${dateText(s.date)}">
            <span>${esc(date[0])} · ${esc(date[1])} 月</span><b>${esc(date[2])}</b></time>
            <span class="entry-copy"><strong>${esc(s.title)}</strong><small>${s.startTime ? esc(s.startTime) + ' 香港時間 · ' : ''}${s.attendees?.length ? `${s.attendees.length} 位角色出席 · ` : ''}${s.published ? '已發布回顧' : '尚未發布回顧'}</small></span><span aria-hidden="true">→</span></a>`;
    }
    function characterView(c, g) {
        return `<article class="character"><span class="initial" aria-hidden="true">${esc([...(c.name || '？')][0])}</span><div><h3>${esc(c.name)}</h3>
            ${c.bio ? `<p class="prose">${esc(c.bio)}</p>` : ''}
            ${c.mine ? button('編輯我的角色', 'edit-character', c._id, 'mini') : ''}
            ${g.gm && c.canPublish ? button(c.shared ? '撤回角色展示' : '加入公開展示', 'share-character', c._id, 'mini') : ''}</div></article>`;
    }
    function groupPage() {
        const g = group;
        const publicLink = g.public
            ? `<a class="btn quiet" href="/campaigns/share/${encodeURIComponent(g._id)}">公開展示頁 ↗</a>`
            : '';
        app.innerHTML =
            `<nav class="crumb" aria-label="目前位置"><a href="#/">我的團</a><i>／</i>${esc(g.name)}</nav>` +
            hero(
                g.name,
                [g.system, g.status],
                g,
                g.gm
                    ? button('＋ 新增場次', 'new-session', '', 'primary') + button('邀請團員', 'invite')
                    : ''
            ) +
            `<div class="cols"><section>${sectionHead('場次時間線', `<span class="count">${g.sessions.length} 場</span>`)}
                <div class="timeline">${g.sessions.map((s) => timelineEntry(g, s)).join('') || '<div class="empty">第一場冒險將從這裡開始。</div>'}</div></section>
                <aside>${sectionHead('團中角色', button('＋ 加入角色', 'character', '', 'mini'))}
                <div class="panel cast">${g.characters.map((c) => characterView(c, g)).join('') || '<p class="sub">尚未加入角色。</p>'}</div>
                <div class="actions utility">${g.gm ? button('團設定', 'settings', '', 'quiet') : ''}${publicLink}</div></aside></div>`;
    }
    function publicPage(g) {
        app.innerHTML =
            hero(g.name, [g.system, g.status], g) +
            `<div class="cols"><section>${sectionHead('公開團錄')}${g.sessions.map((s) => `<article class="panel public-recap"><time>${dateText(s.date)}</time><h3>${esc(s.title)}</h3><p class="prose">${esc(s.recap)}</p></article>`).join('') || '<div class="empty">尚無公開回顧。</div>'}</section>
            <aside>${sectionHead('登場角色')}<div class="panel cast">${g.characters.map((c) => characterView(c, {})).join('') || '<p>尚無公開角色。</p>'}</div></aside></div>`;
    }
    function recapPane(s, g) {
        const draftReady = g.gm && !s.published && s.draft;
        const content = s.published || (draftReady ? s.draft : '');
        return `<article class="panel manuscript">${sectionHead('劇情回顧', draftReady ? '<span class="tag">草稿</span>' : '')}
            ${content ? `<p class="prose reading">${esc(content)}</p>` : `<p class="empty-inline">尚未發布這一場的回顧。</p>`}
            ${
                g.gm
                    ? `<div class="actions">${button(s.draft || s.published ? '編輯團錄' : '撰寫團錄', 'edit-recap', '', 'primary')}
            ${g.pilot && (page > 0 || cues.length > 0) ? button('產生回顧', 'generate') : ''}${s.publicRecap ? button('撤回公開回顧', 'unshare', '', 'quiet') : ''}</div>
            ${s.recapState ? `<p class="sub">${esc(stateNames[s.recapState] || s.recapState)} ${esc(s.recapError)}</p>` : ''}`
                    : ''
            }</article>`;
    }
    function recordPane(s, g) {
        const ready = s.media.filter((m) => m.state === 'ready');
        const cost = Math.ceil(ready.reduce((n, m) => n + m.duration, 0) / 6000) / 10;
        return `<section class="panel">${sectionHead('錄音與逐字稿', `<span class="tag ${s.live ? 'active' : ''}">${s.live ? (s.live.recording ? '錄音中' : 'Discord 已連接') : 'Discord 未連接'}</span>`)}
        ${s.live?.notice ? `<p class="sub">${esc(s.live.notice)}</p>` : ''}
        ${
            g.gm
                ? `<div class="actions">${!s.live ? button('配對 Discord', 'pair', '', 'primary') : ''}
        ${button('匯入 Craig 檔案', 'import')}${ready.length > 0 && g.pilot ? button('轉錄 ' + cost + ' 音軌分鐘', 'transcribe') : ''}</div>`
                : ''
        }
        ${s.media
            .map(
                (
                    m
                ) => `<div class="listrow"><div><strong>${esc(m.speaker)}</strong> · ${esc(m.name)} <span class="tag">${esc(stateNames[m.state] || m.state)}</span></div><div class="actions">
        ${g.gm ? button('對應角色', 'speaker', m._id, 'mini') : ''}
        ${m.duration && m.state !== 'expired' ? button('回聽', 'listen', m._id, 'mini') + `<a class="btn mini" href="/campaigns/api/media/${encodeURIComponent(m._id)}/audio" download="${esc(m.name)}.flac">下載</a>` : ''}
        ${m.state === 'failed' ? esc(m.error) + (g.gm && m.pending == null ? button('重試', 'retry', m._id, 'mini') : '') : ''}</div></div>`
            )
            .join('')}
        <audio controls id="replay" hidden></audio><div id="cues"></div></section>`;
    }
    function musicPane(s) {
        const playback = s.live
            ? `<div class="transport"><div class="actions">${button('暫停', 'pause')}${button('繼續', 'resume')}${button('停止', 'stop')}</div><label>音量<input id="volume" type="range" min="0" max="100" value="60"></label></div>`
            : '<p class="sub playback-hint">可先查看曲目。配對 Discord 後，便能在語音頻道播放。</p>';
        return `<section class="panel">${sectionHead('場景配樂', `<span class="tag ${s.live ? 'active' : ''}">${s.live ? 'Discord 已連接' : 'Discord 未連接'}</span>`)}
        <div class="score">${input('時代', 'era', '1920年代')}${input('氛圍', 'mood', '懸疑')}
        <label>緊張度 <span class="meter"><input type="range" name="tension" min="1" max="5" value="2"><output id="tension-value">2 / 5</output></span></label></div>
        <div class="actions">${s.live ? button('按場景播放', 'scene-play', '', 'primary') : button('配對 Discord', 'pair', '', 'primary')}${button('查看曲目', 'match')}${button('上傳配樂', 'upload-song', '', 'quiet')}</div>
        ${!s.live ? playback : ''}<div id="songs" aria-live="polite"></div>${s.live ? playback : ''}</section>`;
    }
    function selectPane(name, updateUrl = false) {
        const tabs = [...document.querySelectorAll('[data-pane]')];
        const selected = tabs.find((tab) => tab.dataset.pane === name) || tabs[0];
        for (const tab of tabs) {
            const current = tab === selected;
            tab.setAttribute('aria-selected', String(current));
            tab.tabIndex = current ? 0 : -1;
            document.getElementById(tab.getAttribute('aria-controls')).hidden = !current;
        }
        if (updateUrl)
            history.replaceState(null, '', `#/g/${group._id}/s/${scene._id}/${selected.dataset.pane}`);
    }
    function rsvpView(s) {
        const replies = s.rsvps || [];
        return `<div class="rsvp-row"><div><h2>出席回覆</h2><p class="sub">你的回覆 · ${rsvpLabels[s.myRsvp] || '尚未回覆'}</p></div>
            <fieldset class="rsvp-choices" aria-label="我的出席回覆">${Object.entries(rsvpLabels)
                .map(
                    ([value, label]) =>
                        `<button type="button" data-act="rsvp" data-id="${value}" aria-pressed="${s.myRsvp === value}">${label}</button>`
                )
                .join('')}
                ${s.myRsvp ? button('撤回', 'rsvp', '', 'quiet') : ''}</fieldset></div>
            ${
                replies.length > 0
                    ? `<details class="rsvp-list"><summary>查看團員回覆（${replies.length}）</summary><dl>${Object.entries(
                          rsvpLabels
                      )
                          .map(([value, label]) => {
                              const names = replies
                                  .filter((r) => r.status === value)
                                  .map((r) => esc(r.name));
                              return names.length > 0
                                  ? `<dt>${label}</dt><dd>${names.join('、')}</dd>`
                                  : '';
                          })
                          .join('')}</dl></details>`
                    : ''
            }`;
    }
    function scenePage() {
        const s = scene,
            g = group;
        const attending = g.characters.filter((c) => s.attendees.includes(c._id));
        const panes = [
            ['recap', '團錄'],
            ['record', '錄音'],
            ...(g.gm ? [['music', '配樂']] : []),
            ['notes', '私筆']
        ];
        const contents = {
            recap: recapPane(s, g),
            record: recordPane(s, g),
            music: g.gm ? musicPane(s) : '',
            notes: `<section class="panel manuscript">${sectionHead('我的私人筆記', '<span class="tag">只限本人</span>')}
                <p class="${s.note ? 'prose reading' : 'empty-inline'}">${esc(s.note || '你可以在這裡記下角色的線索和想法。')}</p>
                <div class="actions">${button('寫筆記', 'note', '', 'primary')}</div></section>`
        };
        app.innerHTML = `<nav class="crumb" aria-label="目前位置"><a href="#/">我的團</a><i>／</i><a href="#/g/${g._id}">${esc(g.name)}</a><i>／</i>場次</nav>
            <div class="scene-head"><div><time datetime="${dateText(s.date)}">${sessionWhen(s)}</time><h1>${esc(s.title)}</h1></div>
            <div class="scene-tools">${g.gm ? button('更改開團時間', 'reschedule') : ''}${button('重新整理', 'refresh', '', 'quiet')}</div></div>
            <section id="rsvp-panel" aria-label="出席回覆">${rsvpView(s)}</section>
            <div class="scene-layout"><div class="workbench"><div class="tabs" role="tablist" aria-label="場次工具">
            ${panes.map(([id, label]) => `<button type="button" role="tab" id="tab-${id}" data-pane="${id}" aria-controls="pane-${id}">${label}</button>`).join('')}</div>
            ${panes.map(([id]) => `<div role="tabpanel" id="pane-${id}" tabindex="0" aria-labelledby="tab-${id}" hidden>${contents[id]}</div>`).join('')}</div>
            <aside class="session-info"><h2>場次資料</h2><dl><dt>跑團</dt><dd><a href="#/g/${g._id}">${esc(g.name)}</a></dd><dt>轉錄語言</dt><dd>${esc(s.locale === 'zh-TW' ? '台灣華語' : '香港粵語')}</dd>
            <dt>出席角色</dt><dd>${esc(attending.map((c) => c.name).join('、') || '尚未登記')}</dd></dl></aside></div>`;
        if (g.gm) {
            $('[name=tension]').addEventListener('input', (e) => {
                $('#tension-value').textContent = e.target.value + ' / 5';
            });
            $('#volume')?.addEventListener('change', (e) =>
                callPlayer(`/groups/${g._id}/sessions/${s._id}`, 'volume', {
                    volume: Number(e.target.value)
                }).catch((error) => notify(error.message))
            );
        }
        selectPane(location.hash.split('/')[5] || (s.live?.recording ? 'record' : 'recap'));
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
        const route = location.hash.slice(1).split('/').filter(Boolean);
        app.setAttribute('aria-busy', 'true');
        app.inert = true;
        try {
            const pub = /^\/campaigns\/share\/([^/]+)/.exec(location.pathname);
            if (pub) {
                const data = await api('/public/' + encodeURIComponent(pub[1]));
                if (turn === version) publicPage(data);
                return;
            }
            if (!token) {
                loginPage();
                return;
            }
            const account = me || (await api('/me'));
            if (turn !== version) return;
            me = account;
            $('#account').innerHTML = button(me.name + ' · 登出', 'logout', '', 'mini');
            if (route[0] === 'join' && route[1]) {
                const data = await api('/join', { code: route[1] });
                if (turn === version) location.hash = '/g/' + data.id;
                return;
            }
            if (route[0] !== 'g') {
                const shelfGroups = await api('/groups');
                if (turn !== version) return;
                groups = shelfGroups;
                group = null;
                scene = null;
                home();
                return;
            }
            const nextGroup = await api('/groups/' + encodeURIComponent(route[1]));
            if (turn !== version) return;
            if (route[2] !== 's') {
                group = nextGroup;
                scene = null;
                groupPage();
                return;
            }
            const prefix = '/groups/' + nextGroup._id + '/sessions/' + encodeURIComponent(route[3]);
            const nextPage = scene?._id === route[3] ? page : 0;
            const [nextScene, nextCues] = await Promise.all([
                api(prefix),
                api(prefix + '/cues?offset=' + nextPage * 100)
            ]);
            if (turn === version) {
                group = nextGroup;
                scene = nextScene;
                page = nextPage;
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
            if (turn === version) {
                app.setAttribute('aria-busy', 'false');
                app.inert = false;
            }
        }
    }
    async function callPlayer(sceneUrl, action, extra = {}) {
        await api(sceneUrl + '/player', { action, ...extra });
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
        const turn = version;
        const groupId = group?._id;
        const groupUrl = group && '/groups/' + groupId;
        const sceneUrl = scene && groupUrl + '/sessions/' + scene._id;
        const post = (path, data = {}) => api(sceneUrl + path, data);
        switch (name) {
            case 'reset-filter':
                filter = '全部';
                search = '';
                $('#search').value = '';
                shelf();
                $('#search').focus();
                return;
            case 'copy': {
                const el = $('#fields input[readonly]');
                if (!el) return;
                el.select();
                try {
                    await navigator.clipboard.writeText(el.value);
                    $('#fields [data-act=copy]').textContent = '已複製';
                } catch {
                    $('#fields [data-act=copy]').textContent = '請手動複製';
                }
                return;
            }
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
                    input('團名', 'name') + input('遊戲系統', 'system', '', false) + coverPicker(),
                    async (f) => {
                        const g = await api('/groups', Object.fromEntries(f));
                        if (turn === version) location.hash = '/g/' + g.id;
                    }
                );
            case 'join':
                return dialog(
                    '加入團',
                    input('邀請碼', 'code'),
                    async (f) => {
                        const g = await api('/join', { code: f.get('code').split('/').pop() });
                        if (turn === version) location.hash = '/g/' + g.id;
                    },
                    '加入'
                );
            case 'settings':
                return dialog(
                    '團設定',
                    input('團名', 'name', group.name) +
                        input('遊戲系統', 'system', group.system, false) +
                        coverPicker(group.cover) +
                        select('狀態', 'status', ['進行中', '暫停', '完結'], group.status) +
                        checked('啟用公開展示頁', 'public', group.public),
                    async (f) =>
                        api(groupUrl + '/settings', { ...Object.fromEntries(f), public: f.has('public') })
                );
            case 'invite': {
                const { code } = await api(groupUrl + '/invite', {});
                if (turn !== version) return;
                return dialog(
                    '邀請團員',
                    copyField(
                        '邀請連結（七天內有效）',
                        'link',
                        location.origin + '/campaigns#/join/' + code
                    ),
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
                        api(groupUrl + '/characters', {
                            ...Object.fromEntries(f),
                            canPublish: f.has('canPublish')
                        })
                );
            case 'share-character':
                await api(groupUrl + '/characters/' + id + '/share', {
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
                        api(groupUrl + '/characters/' + id + '/edit', {
                            ...Object.fromEntries(f),
                            canPublish: f.has('canPublish')
                        })
                );
            }
            case 'new-session':
                return dialog(
                    '新增場次',
                    input('場次標題', 'title') +
                        scheduleFields(new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)) +
                        select('轉錄語言', 'locale', [
                            ['zh-HK', '香港粵語'],
                            ['zh-TW', '台灣華語']
                        ]) +
                        group.characters
                            .map((c) => checked('出席 · ' + c.name, 'attendees', false, c._id))
                            .join(''),
                    async (f) => {
                        const s = await api(groupUrl + '/sessions', {
                            ...Object.fromEntries(f),
                            attendees: f.getAll('attendees')
                        });
                        if (turn === version) location.hash = '/g/' + groupId + '/s/' + s.id;
                    }
                );
            case 'reschedule': {
                const url = sceneUrl + '/schedule';
                const revision = scene.scheduleRevision;
                return dialog(
                    '更改開團時間',
                    scheduleFields(scene.date, scene.startTime) +
                        '<p class="sub">更改日期或時間後，團員需要重新回覆出席。</p>',
                    (f) => api(url, { ...Object.fromEntries(f), revision }),
                    '儲存時間'
                );
            }
            case 'rsvp': {
                const panel = $('#rsvp-panel');
                const choices = panel.querySelector('fieldset');
                choices.disabled = true;
                try {
                    const result = await post('/rsvp', { status: id, revision: scene.scheduleRevision });
                    if (!panel.isConnected) return;
                    const open = panel.querySelector('details')?.open;
                    Object.assign(scene, result);
                    panel.innerHTML = rsvpView(scene);
                    const list = panel.querySelector('details');
                    if (list && open) list.open = true;
                    (panel.querySelector('[aria-pressed="true"]') || panel.querySelector('button')).focus();
                    notify(id ? '已儲存出席回覆' : '已撤回出席回覆');
                } finally {
                    choices.disabled = false;
                }
                return;
            }
            case 'edit-recap':
                return dialog(
                    '編輯劇情回顧',
                    area('回顧草稿', 'draft', scene.draft) +
                        (scene.suggested && scene.suggested !== scene.draft
                            ? `<details><summary>模型建議稿</summary><p class="prose">${esc(scene.suggested)}</p></details>`
                            : '') +
                        select(
                            '儲存方式',
                            'audience',
                            [
                                ['draft', '只儲存 GM 草稿'],
                                ['members', '發布給團員'],
                                ['public', '發布給團員並加入公開展示頁']
                            ],
                            'draft'
                        ),
                    (f) =>
                        post('/recap', {
                            draft: f.get('draft'),
                            publish: ['members', 'public'].includes(f.get('audience')),
                            public: f.get('audience') === 'public'
                        })
                );
            case 'unshare':
                await post('/recap', { unshare: true });
                return render();
            case 'note':
                return dialog('私人筆記', area('只有你能閱讀', 'text', scene.note), (f) =>
                    post('/note', Object.fromEntries(f))
                );
            case 'pair': {
                const { code } = await post('/pair');
                if (turn !== version) return;
                return dialog(
                    '配對 Discord',
                    copyField('在語音頻道使用（十分鐘內有效）', 'command', '/campaign bind code:' + code),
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
                                sceneUrl +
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
            case 'next': {
                const request = ++cueRequest;
                const nextPage = page + (name === 'prev' ? -1 : 1);
                const nextCues = await api(sceneUrl + '/cues?offset=' + nextPage * 100);
                if (turn !== version || request !== cueRequest) return;
                page = nextPage;
                cues = nextCues;
                return showCues();
            }
            case 'scene-play':
            case 'match': {
                const fields = Object.fromEntries(
                    ['era', 'mood', 'tension'].map((k) => [
                        k,
                        app.querySelector('[name="' + k + '"]').value
                    ])
                );
                const tracks = await api(groupUrl + '/music?' + new URLSearchParams(fields));
                if (turn !== version) return;
                if (name === 'scene-play' && tracks[0]?.exact) {
                    await callPlayer(sceneUrl, 'play', { track: tracks[0]._id });
                    if (turn !== version) return;
                }
                $('#songs').innerHTML =
                    `<p class="sub">${tracks.some((t) => t.exact) ? '符合場景的曲目排在最前。' : '沒有完全相符的曲目，以下按接近程度排列。'}</p>` +
                    tracks
                        .map(
                            (t) =>
                                `<div class="listrow">${scene.live ? button('播放', 'play', t._id, 'mini') : ''} <strong>${esc(t.title)}</strong> · ${esc(t.era)} ／ ${esc(t.mood)} ／ ${esc(t.tension)}</div>`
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
                        await api(groupUrl + '/music?' + new URLSearchParams(f), file);
                    }
                );
            case 'play':
                return callPlayer(sceneUrl, 'play', { track: id });
            case 'pause':
            case 'resume':
            case 'stop':
                return callPlayer(sceneUrl, name);
        }
    }
    document.addEventListener('click', async (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.filter) {
            filter = b.dataset.filter;
            shelf();
            return;
        }
        if (b.dataset.pane) {
            selectPane(b.dataset.pane, true);
            return;
        }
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
        const save = modalSave;
        const hash = location.hash;
        b.disabled = true;
        try {
            await save(new FormData(e.currentTarget));
            if (!modal.open || save !== modalSave) return;
            modal.close();
            if (hash === location.hash) await render();
        } catch (error) {
            notify(error.message);
            if (!modal.open || save !== modalSave) return;
            $('#fields .form-error')?.remove();
            const p = document.createElement('p');
            p.className = 'form-error';
            p.setAttribute('role', 'alert');
            p.textContent = error.message;
            $('#fields').append(p);
        } finally {
            if (save === modalSave) b.disabled = false;
        }
    });
    document.querySelector('.skip').addEventListener('click', (e) => {
        e.preventDefault();
        app.focus();
    });
    document.addEventListener('keydown', (e) => {
        const tab = e.target.closest('[data-pane]');
        if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        const tabs = [...tab.parentElement.querySelectorAll('[data-pane]')];
        let index = tabs.indexOf(tab);
        if (e.key === 'Home') index = 0;
        if (e.key === 'End') index = tabs.length - 1;
        if (e.key === 'ArrowLeft') index = (index + tabs.length - 1) % tabs.length;
        if (e.key === 'ArrowRight') index = (index + 1) % tabs.length;
        e.preventDefault();
        selectPane(tabs[index].dataset.pane, true);
        tabs[index].focus();
    });
    window.addEventListener('hashchange', () => {
        if (modal.open) modal.close();
        render();
    });
    render();
})();
