import { labelText } from './locale.mjs';
import { materials, drawDie } from './dice.mjs';
import { layer } from './scene.mjs';
import { $, api, button, node, run, reduced, download } from './ui.mjs';

export function initRoll({ add, selected, scene, beforeChange, change }) {
    let result = null,
        style = 0,
        display = 'physical',
        anim = 0,
        busy = false;
    for (let i = 2; i <= 100; i++) $('sides').add(new Option('D' + i, i));
    $('sides').value = 20;
    async function engine() {
        const kind = $('engine').value;
        $('standard').hidden = kind !== 'physical';
        $('systemsLabel').hidden = kind !== 'bc';
        $('commandLabel').hidden = kind === 'physical';
        $('command').value = kind === 'bc' ? 'CC<=65' : '2d6+3';
        if (kind === 'bc' && $('systems').options.length === 0) {
            const systems = await api('theater/systems');
            for (const s of systems) $('systems').add(new Option(s.name + ' · ' + s.id, s.id));
            $('systems').value = 'Cthulhu7th:ChineseTraditional';
        }
    }
    $('engine').addEventListener('change', run(engine));
    function preview(animate = false) {
        cancelAnimationFrame(anim);
        $('result').replaceChildren();
        $('insertRoll').hidden = !result || result.secret;
        if (!result) return;
        if (result.secret) $('result').append(node('strong', labelText('暗骰 · 僅 GM 可見')));
        if (result.dice.length > 0 && display === 'physical') {
            const cv = node('canvas'),
                d = 100,
                cols = Math.min(5, result.dice.length);
            cv.width = 500;
            cv.height = Math.ceil(result.dice.length / 5) * d;
            $('result').append(cv);
            const start = performance.now(),
                ctx = cv.getContext('2d');
            function tick() {
                const t =
                    animate && !reduced.matches ? Math.max(0, 1 - (performance.now() - start) / 620) : 0;
                ctx.clearRect(0, 0, cv.width, cv.height);
                for (const [i, { sides, value }] of result.dice.entries())
                    drawDie(
                        ctx,
                        (cv.width - cols * d) / 2 + ((i % 5) + 0.5) * d,
                        (Math.floor(i / 5) + 0.5) * d,
                        48,
                        sides,
                        value,
                        style,
                        t * t * 6.28,
                    );
                if (t) anim = requestAnimationFrame(tick);
            }
            tick();
        }
        $('result').append(node('div', result.text));
        if (result.dice.length === 0) $('result').append(node('small', labelText('此判定以文字呈現。')));
    }
    function gallery() {
        const n = Number($('sides').value);
        for (const [i, [name]] of materials.entries()) {
            let b = $('materials').children[i];
            if (!b) {
                b = button(
                    name,
                    () => {
                        style = i;
                        apply();
                    },
                    'material',
                );
                const cv = node('canvas');
                cv.width = 68;
                cv.height = 72;
                b.prepend(cv);
                $('materials').append(b);
            }
            b.setAttribute('aria-pressed', String(i === style));
            const c = b.firstChild.getContext('2d');
            c.clearRect(0, 0, 68, 72);
            drawDie(c, 34, 36, 32, n, n, i);
        }
    }
    function apply() {
        const l = selected();
        if (l?.kind === 'dice' && (l.style !== style || l.display !== display)) {
            beforeChange();
            Object.assign(l, { style, display });
            change();
        }
        gallery();
        preview();
    }
    const atlas = button(
        labelText('骰面圖鑑'),
        () => {
            const n = Number($('sides').value);
            const name = 'D' + n + ' · ' + materials[style][0];
            $('menuTitle').textContent = name + ' · 1–' + n;
            const cv = node('canvas'),
                cols = Math.min(n, 5);
            cv.width = cols * 130;
            cv.height = Math.ceil(n / cols) * 130;
            cv.style.width = '100%';
            const c = cv.getContext('2d');
            for (let i = 0; i < n; i++)
                drawDie(c, ((i % cols) + 0.5) * 130, (Math.floor(i / cols) + 0.5) * 130, 56, n, i + 1, style);
            $('options').replaceChildren(
                button(labelText('下載透明 PNG'), () => cv.toBlob((data) => download(data, name + '.png'))),
                cv,
            );
            $('menu').showModal();
        },
        'wide',
    );
    atlas.style.marginTop = '12px';
    $('materials').after(atlas);
    $('sides').addEventListener('change', gallery);
    $('display').addEventListener('change', () => {
        display = $('display').value;
        apply();
    });
    $('rollForm').addEventListener(
        'submit',
        run(async (e) => {
            e.preventDefault();
            if (busy) return;
            const origin = scene();
            busy = true;
            $('roll').disabled = true;
            result = null;
            preview();
            const kind = $('engine').value,
                command = $('command').value.trim();
            try {
                let data;
                if (kind === 'hk') {
                    if (!command) throw new Error(labelText('請輸入 HKTRPG 擲骰指令。'));
                    data = await api('local?msg=' + encodeURIComponent(command));
                    if (data.deferred) throw new Error(labelText('HKTRPG 正在排隊，尚未取得結果。'));
                    if (!data.message) throw new Error(labelText('HKTRPG 未回傳結果，請檢查擲骰指令。'));
                    data = { text: data.message, dice: [], secret: /^(?:dr|ddr|dddr)\b/i.test(command) };
                } else {
                    data = await api('theater/roll', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            engine: kind,
                            system: $('systems').value,
                            command,
                            sides: Number($('sides').value),
                            count: Number($('quantity').value),
                        }),
                    });
                }
                if (data.text.length > 2000) throw new Error(labelText('結果超過 2,000 字，請縮短指令。'));
                if (
                    data.count > 20 ||
                    data.dice.some(
                        (d) =>
                            !Number.isInteger(d.value) ||
                            !Number.isInteger(d.sides) ||
                            d.value < 1 ||
                            d.value > d.sides ||
                            d.sides < 2 ||
                            d.sides > 100,
                    )
                )
                    data.dice = [];
                if (origin !== scene()) return;
                result = data;
                preview(true);
            } finally {
                busy = false;
                $('roll').disabled = false;
            }
        }),
    );
    $('insertRoll').addEventListener(
        'click',
        run(() => {
            if (!result || result.secret) return;
            add(layer('dice', { text: result.text, dice: result.dice, style, display }));
        }),
    );
    gallery();
    return (reset = false) => {
        if (reset) {
            result = null;
            preview();
        }
        const l = selected();
        if (l?.kind === 'dice') {
            style = l.style;
            display = l.display;
            $('display').value = display;
            gallery();
            preview();
        }
    };
}
