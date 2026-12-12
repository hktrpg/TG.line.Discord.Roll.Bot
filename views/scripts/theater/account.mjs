import { labelText as t } from './locale.mjs';
import { valid } from './scene.mjs';
import { $, api, button, node, toast } from './ui.mjs';

const sessionKey = 'theater-card-session';
const action = { roll: t('擲骰'), publish: t('發佈場景'), send: t('傳送此圖') };
const date = (value) => new Date(value).toLocaleString();

export function initAccount({ getProject, replaceProject, resetRoll, recallRoll }) {
    let token,
        profile,
        busy = false;
    const dialog = $('accountDialog');
    const pendingHistory = new Set();
    const say = (text) => ($('accountStatus').textContent = text);
    function session(value) {
        if (token !== value) resetRoll();
        token = value;
        profile = null;
        pendingHistory.clear();
        try {
            if (value) sessionStorage.setItem(sessionKey, value);
            else sessionStorage.removeItem(sessionKey);
        } catch {}
        $('account').textContent = t('登入');
        $('guestPanel').hidden = false;
        $('profilePanel').hidden = true;
        $('recentActivity').replaceChildren();
        $('cloudSlot').replaceChildren();
        $('target').replaceChildren();
        $('accountName').textContent = '';
        $('loginForm').reset();
    }
    async function request(path = '', options = {}) {
        const activeToken = token;
        try {
            const data = await api('theater/account' + path, {
                ...options,
                headers: { ...options.headers, Authorization: 'Bearer ' + activeToken },
            });
            if (!activeToken || activeToken !== token) throw new Error(t('請重新登入角色卡帳戶。'));
            return data;
        } catch (error) {
            if (error.status === 401 && token === activeToken) session(null);
            throw error;
        }
    }
    function render() {
        $('account').textContent = profile.userName;
        $('accountName').textContent = profile.userName;
        $('guestPanel').hidden = true;
        $('profilePanel').hidden = false;
        const previous = $('cloudSlot').value;
        const slots = Array.from({ length: 5 }, (_, i) => {
            const save = profile.projects.find((p) => p.slot === i + 1);
            return new Option(
                i + 1 + ' · ' + (save ? save.name + ' · ' + date(save.date) : t('空白')),
                i + 1,
            );
        });
        $('cloudSlot').replaceChildren(...slots);
        if (previous) $('cloudSlot').value = previous;
        $('recentActivity').replaceChildren(
            ...[...profile.history].reverse().map((entry) => {
                const row = node('li');
                const summary = node('div', undefined, 'sectionhead');
                summary.append(node('small', date(entry.date) + ' · ' + action[entry.kind]));
                if (entry.kind === 'roll' && !entry.secret && !entry.roll?.secret) {
                    summary.append(
                        button(
                            t('取回結果'),
                            () => {
                                dialog.close();
                                recallRoll(entry);
                            },
                            'recall',
                        ),
                    );
                }
                row.append(summary, node('div', entry.text));
                return row;
            }),
        );
    }
    async function refresh() {
        // Opening Recent activity immediately after a roll must include its pending write.
        const owner = token;
        await Promise.all(pendingHistory);
        if (!owner || owner !== token) throw new Error(t('請重新登入角色卡帳戶。'));
        profile = await request();
        render();
        return profile.targets;
    }
    async function task(fn) {
        if (busy) return;
        busy = true;
        say('');
        $('accountActions').disabled = true;
        try {
            await fn();
        } catch (error) {
            say(error.message);
        } finally {
            $('accountActions').disabled = false;
            busy = false;
        }
    }
    $('account').hidden = false;
    $('account').addEventListener('click', () => {
        try {
            $('reuseCard').hidden = !localStorage.getItem('jwtToken');
        } catch {
            $('reuseCard').hidden = true;
        }
        dialog.showModal();
        if (token) task(refresh);
    });
    dialog.addEventListener('close', () => $('loginForm').reset());
    $('loginForm').addEventListener('submit', (event) => {
        event.preventDefault();
        task(async () => {
            const body = JSON.stringify({
                userName: $('loginName').value,
                userPassword: $('loginPassword').value,
            });
            $('loginPassword').value = '';
            const result = await api('theater/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
            });
            session(result.token);
            await refresh();
        });
    });
    $('reuseCard').addEventListener('click', () =>
        task(async () => {
            session(localStorage.getItem('jwtToken'));
            await refresh();
        }),
    );
    $('signOut').addEventListener('click', () => {
        session(null);
        say('');
        dialog.close();
    });
    $('saveCloud').addEventListener('click', () =>
        task(async () => {
            const slot = Number($('cloudSlot').value);
            const existing = profile.projects.find((p) => p.slot === slot);
            if (existing && !confirm(t('覆寫存檔？') + ' ' + existing.name)) return;
            const draft = getProject();
            if (!valid(draft)) throw new Error(t('專案格式無效。'));
            const body = JSON.stringify(draft);
            if (new Blob([body]).size > 12 * 1024 ** 2) throw new Error(t('雲端專案上限為 12 MiB。'));
            await request('/projects/' + slot + '?version=' + (existing?.version ?? 0), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
            });
            await refresh();
            say(t('已儲存專案。'));
        }),
    );
    $('loadCloud').addEventListener('click', () =>
        task(async () => {
            const draft = await request('/projects/' + $('cloudSlot').value);
            if (await replaceProject(draft)) dialog.close();
        }),
    );
    try {
        token = sessionStorage.getItem(sessionKey);
        if (token) task(refresh);
    } catch {}
    return {
        get token() {
            return token;
        },
        targets: async () => (token ? refresh() : []),
        record(kind, text, owner, roll) {
            if (!owner || owner !== token) return;
            const save = request('/history', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ kind, text: text.slice(0, 2000), roll }),
            })
                .catch(() => {
                    if (owner === token) toast(t('未能儲存使用紀錄。'));
                })
                .finally(() => pendingHistory.delete(save));
            pendingHistory.add(save);
        },
    };
}
