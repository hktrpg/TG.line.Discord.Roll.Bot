import { labelText as t } from './locale.mjs';
import { node, run } from './ui.mjs';

let active;
export function closePopup() {
    active?.abort();
    active = null;
}

// These are pointer menus. Opening one never focuses a dialog or traps the editor.
export function popup(event, title, items) {
    event.preventDefault();
    closePopup();
    active = new AbortController();
    const { signal } = active;
    const host = event.target.closest('dialog') || document.body;
    const anchor = event.currentTarget.getBoundingClientRect();
    const x = event.clientX || anchor.left,
        y = event.clientY || anchor.bottom;
    const panels = [],
        parents = [];
    let timer;
    function trim(depth) {
        clearTimeout(timer);
        while (panels.length > depth) panels.pop().remove();
    }
    function open(entries, depth, parent) {
        trim(depth);
        const menu = node('div', undefined, 'quickMenu');
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', title);
        panels.push(menu);
        parents[depth] = parent;
        if (!depth) menu.append(node('strong', title));
        else if (innerWidth < 480) {
            const back = node('button', '‹  ' + parent.firstChild.textContent);
            back.type = 'button';
            back.addEventListener('click', () => trim(depth));
            menu.append(back, node('hr'));
        }
        const toggles = [];
        function refreshChecks() {
            for (const { row, checked } of toggles) row.setAttribute('aria-checked', checked());
        }
        for (const item of entries) {
            if (!item) {
                menu.append(node('hr'));
                continue;
            }
            const [label, action, hint, checked] = item;
            const sub = Array.isArray(action);
            const row = node('button');
            row.type = 'button';
            row.disabled = !action;
            row.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemcheckbox');
            const live = typeof checked === 'function';
            if (live) toggles.push({ row, checked });
            else if (checked !== undefined) row.setAttribute('aria-checked', checked);
            if (sub) row.setAttribute('aria-haspopup', 'menu');
            if (label.length > 20) row.title = t(label);
            row.append(node('span', t(label)), node('kbd', sub ? '›' : hint || ''));
            const expand = () => {
                clearTimeout(timer);
                open(action, depth + 1, row);
            };
            row.addEventListener('pointerenter', () => {
                clearTimeout(timer);
                if (innerWidth >= 480) timer = setTimeout(() => (sub ? expand() : trim(depth + 1)), 160);
            });
            row.addEventListener(
                'click',
                sub
                    ? expand
                    : run(async () => {
                          if (!live) closePopup();
                          await action();
                          if (live) refreshChecks();
                      }),
            );
            menu.append(row);
        }
        refreshChecks();
        menu.addEventListener('contextmenu', (e) => e.preventDefault());
        menu.addEventListener('scroll', () => trim(depth + 1));
        host.append(menu);
        const rect = parent?.getBoundingClientRect();
        let left = rect ? rect.right + 3 : x;
        if (rect && left + menu.offsetWidth > innerWidth) left = rect.left - menu.offsetWidth - 3;
        if (rect && innerWidth < 480) left = rect.left;
        menu.style.left = Math.max(5, Math.min(left, innerWidth - menu.offsetWidth - 5)) + 'px';
        menu.style.top = Math.max(5, Math.min(rect?.top ?? y, innerHeight - menu.offsetHeight - 5)) + 'px';
    }
    open(items, 0);
    signal.addEventListener('abort', () => trim(0));
    document.addEventListener(
        'pointerdown',
        (e) => {
            if (!e.target.closest('.quickMenu')) closePopup();
        },
        { capture: true, signal },
    );
    document.addEventListener(
        'keydown',
        (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                closePopup();
                return;
            }
            if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter', ' '].includes(e.key)) {
                closePopup();
                return;
            }
            e.preventDefault();
            clearTimeout(timer);
            const depth = panels.length - 1;
            const buttons = [...panels[depth].querySelectorAll('button:enabled')];
            const i = buttons.indexOf(document.activeElement);
            if (e.key === 'ArrowLeft') {
                if (depth > 0) {
                    trim(depth);
                    parents[depth].focus();
                }
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                const previous = e.key === 'ArrowUp';
                if (i === -1) buttons.at(previous ? -1 : 0)?.focus();
                else buttons[(i + (previous ? -1 : 1) + buttons.length) % buttons.length]?.focus();
            } else if (i !== -1 && (e.key !== 'ArrowRight' || buttons[i].hasAttribute('aria-haspopup'))) {
                buttons[i].click();
                panels[depth + 1]?.querySelector('button:enabled')?.focus();
            }
        },
        { capture: true, signal },
    );
    window.addEventListener('resize', closePopup, { signal });
    window.addEventListener('blur', closePopup, { signal });
    const initialScroll = window.scrollY;
    window.addEventListener(
        'scroll',
        () => {
            if (window.scrollY !== initialScroll) closePopup();
        },
        { signal },
    );
}
