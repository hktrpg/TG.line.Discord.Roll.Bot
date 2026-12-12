import { labelText as t } from './locale.mjs';
import { $, run } from './ui.mjs';
import { render } from './scene.mjs';
import { pauseMedia } from './media.mjs';

function voiceInput(wake) {
    const mic = $('voiceMic'),
        meter = $('voiceLevel');
    let context,
        stream,
        analyser,
        buffer,
        held = false,
        level = 0,
        revision = 0;
    function stop() {
        revision++;
        for (const track of stream?.getTracks() || []) track.stop();
        context?.close();
        stream = context = analyser = null;
        held = false;
        meter.value = level = 0;
        mic.setAttribute('aria-pressed', 'false');
        mic.textContent = t('啟用聲控');
        mic.disabled = false;
        wake();
    }
    mic.addEventListener(
        'click',
        run(async () => {
            if (stream) return stop();
            if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext)
                throw new Error(t('此瀏覽器無法使用咪高峰。'));
            const id = ++revision;
            mic.disabled = true;
            try {
                const input = await navigator.mediaDevices.getUserMedia({ audio: true });
                if (id !== revision) {
                    for (const track of input.getTracks()) track.stop();
                    return;
                }
                stream = input;
                const audio = new AudioContext();
                context = audio;
                await audio.resume();
                if (id !== revision) return;
                analyser = audio.createAnalyser();
                analyser.fftSize = 512;
                buffer = new Float32Array(analyser.fftSize);
                // The analyser has no output connection. Never route the mic to speakers or a recorder.
                audio.createMediaStreamSource(input).connect(analyser);
                input.getAudioTracks()[0].addEventListener('ended', () => {
                    if (id === revision) stop();
                });
                mic.setAttribute('aria-pressed', 'true');
                mic.textContent = t('關閉聲控');
                mic.disabled = false;
                wake();
            } catch (error) {
                if (id === revision) stop();
                throw error;
            }
        }),
    );
    function hold(active) {
        if (held === active) return;
        held = active;
        wake();
    }
    window.addEventListener('blur', () => hold(false));
    document.addEventListener('keyup', (event) => {
        if (event.key.toLowerCase() === 'v') hold(false);
    });
    return {
        hold,
        stop,
        active: () => !!analyser || held || level > 0,
        sample() {
            let target = 0;
            if (analyser) {
                analyser.getFloatTimeDomainData(buffer);
                const rms = Math.sqrt(buffer.reduce((sum, x) => sum + x * x, 0) / buffer.length);
                target = Math.min(1, Math.max(0, (rms - 0.012) * 12));
            }
            level = held ? 1 : Math.max(target, level * 0.7);
            if (level < 0.01) level = 0;
            meter.value = level;
            return level;
        },
    };
}
export function initLive({ wake, images, stop }) {
    const voice = voiceInput(wake);
    const bar = $('liveBar'),
        toggle = $('liveToggle'),
        take = $('liveTake'),
        black = $('liveBlack'),
        green = $('liveGreen'),
        title = $('liveTitle');
    let output,
        canvas,
        mode = 'off';
    function state(next) {
        mode = next;
        $('liveState').textContent = t({ off: '未開啟', hold: '定格', black: '黑屏', live: '同步中' }[mode]);
        toggle.dataset.mode = bar.dataset.mode = mode;
        take.textContent = t(mode === 'live' ? '定格' : '同步舞台');
        take.disabled = black.disabled = mode === 'off';
        $('liveOpen').textContent = t(mode === 'off' ? '開啟輸出視窗' : '顯示輸出視窗');
    }
    function reveal(open = true) {
        if (!open) voice.stop();
        bar.hidden = !open;
        toggle.setAttribute('aria-expanded', open);
    }
    function blackout() {
        stop();
        pauseMedia(images());
        voice.stop();
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        ctx.resetTransform();
        ctx.fillStyle = 'black';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        state('black');
    }
    function open() {
        reveal();
        if (output && !output.closed) return output.focus();
        const win = window.open('', '_blank', 'popup,width=960,height=540');
        if (!win) throw new Error(t('請允許劇場開啟彈出視窗。'));
        output = win;
        const doc = win.document;
        doc.title = 'HKTRPG · PROGRAM';
        doc.body.style.cssText = 'background:black;margin:0;overflow:hidden';
        canvas = doc.createElement('canvas');
        canvas.style.cssText = 'width:100vw;height:100vh;object-fit:contain;display:block';
        doc.body.append(canvas);
        win.addEventListener('keydown', (e) => {
            if (e.altKey && e.code === 'KeyB') {
                e.preventDefault();
                blackout();
            }
            if (e.altKey && e.key === 'Enter' && !e.repeat) {
                e.preventDefault();
                switchFeed();
            }
        });
        win.addEventListener(
            'pagehide',
            () => {
                if (output !== win) return;
                canvas = output = null;
                state('off');
            },
            { once: true },
        );
        state('black');
    }
    function switchFeed() {
        if (!canvas) return;
        state(mode === 'live' ? 'hold' : 'live');
        wake();
    }
    function frame(scene, cache, options, stage) {
        if (mode !== 'live' || !canvas) return;
        if (!green.checked && title.checked) {
            if (canvas.width !== stage.width) canvas.width = stage.width;
            if (canvas.height !== stage.height) canvas.height = stage.height;
            canvas.getContext('2d').drawImage(stage, 0, 0);
            return;
        }
        const source = { ...scene };
        if (!title.checked) source.titleStyle = 'none';
        if (green.checked) {
            source.layers = scene.layers.filter((l) => l.kind !== 'background');
            source.shade = 0;
            source.tone = source.particle = 'none';
        }
        render(canvas, source, cache, { ...options, green: green.checked });
    }
    state('off');
    toggle.addEventListener('click', () => reveal(bar.hidden));
    $('liveOpen').addEventListener('click', run(open));
    take.addEventListener('click', switchFeed);
    black.addEventListener('click', blackout);
    window.addEventListener('pagehide', () => {
        blackout();
        output?.close();
    });
    return {
        frame,
        voice,
        blackout,
        switchFeed,
        active: () => mode === 'live' || voice.active(),
        items: () => [
            ['開啟輸出視窗', open],
            [mode === 'live' ? '定格' : '同步舞台', canvas && switchFeed, 'Alt+Enter'],
            ['黑屏', canvas && blackout, 'Alt+B'],
            [
                '綠幕',
                () => {
                    green.checked = !green.checked;
                },
                '',
                () => green.checked,
            ],
            [
                '顯示場景名稱',
                () => {
                    title.checked = !title.checked;
                },
                '',
                () => title.checked,
            ],
        ],
    };
}
