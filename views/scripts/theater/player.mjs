import { labelText as t } from './locale.mjs';
import { $, api, reduced } from './ui.mjs';
import { particles } from './scene.mjs';
const prefix = 'theater/rooms';
export async function audience(id) {
    $('audience').hidden = false;
    $('projects').hidden = true;
    $('saved').hidden = true;
    const cv = $('audienceStage'),
        status = $('audienceStatus'),
        ctx = cv.getContext('2d');
    let frames = [],
        follow = true,
        selected,
        current,
        loading,
        gen = 0,
        expired = false,
        playing = false,
        timer,
        anim;
    const index = () => frames.findIndex((item) => item.id === selected);
    function banner() {
        const i = index();
        status.textContent =
            frames.length === 0
                ? t('等待 GM 發佈場景。')
                : (follow ? t('跟隨 GM') : t('回看')) + ' · ' + (i + 1) + ' / ' + frames.length;
        $('backFrame').disabled = i <= 0;
        $('nextFrame').disabled = i < 0 || i === frames.length - 1;
        $('live').disabled = follow;
        $('playFrames').disabled = frames.length < 2;
        $('playFrames').textContent = playing ? t('暫停') : t('播放');
    }
    function stop() {
        playing = false;
        clearTimeout(timer);
        timer = null;
    }
    function schedule(frame) {
        if (!playing || timer) return;
        timer = setTimeout(() => {
            timer = null;
            const next = frames[index() + 1];
            if (next) display(next);
            else {
                stop();
                banner();
            }
        }, frame.seconds * 1000);
    }
    function draw(frame, image) {
        cancelAnimationFrame(anim);
        cv.width = image.naturalWidth;
        cv.height = image.naturalHeight;
        const start = performance.now();
        let last = -Infinity;
        function tick(now) {
            if (now - last >= 40) {
                ctx.drawImage(image, 0, 0);
                particles(ctx, frame, (now - start) / 1000);
                last = now;
            }
            if (frame.particle !== 'none' && !reduced.matches) anim = requestAnimationFrame(tick);
        }
        tick(start);
        if (!reduced.matches && frame.transition !== 'cut') {
            const from =
                frame.transition === 'slide'
                    ? { opacity: 0.25, transform: 'translateX(6px)' }
                    : { opacity: 0.25 };
            cv.animate([from, { opacity: 1, transform: 'none' }], { duration: 300 });
        }
    }
    async function display(frame) {
        if (selected !== frame?.id) {
            clearTimeout(timer);
            timer = null;
            gen++;
            loading = null;
        }
        selected = frame?.id;
        banner();
        if (!frame) return;
        if (current === selected) {
            schedule(frame);
            return;
        }
        if (loading === selected) return;
        loading = selected;
        const g = gen;
        const im = new Image();
        im.src = '/api/' + prefix + '/' + id + '/frames/' + frame.id;
        try {
            await im.decode();
        } catch {
            if (g === gen) {
                loading = null;
                status.textContent = t('讀取畫面失敗，正在重連。');
            }
            return;
        }
        if (g !== gen) return;
        current = frame.id;
        loading = null;
        cv.hidden = false;
        $('audienceTitle').textContent = frame.name;
        cv.setAttribute('aria-label', frame.name);
        draw(frame, im);
        schedule(frame);
    }
    for (const [key, delta] of [
        ['backFrame', -1],
        ['nextFrame', 1],
    ])
        $(key).addEventListener('click', () => {
            const frame = frames[index() + delta];
            if (frame) {
                stop();
                follow = false;
                display(frame);
            }
        });
    $('live').addEventListener('click', () => {
        stop();
        follow = true;
        display(frames.at(-1));
    });
    $('playFrames').addEventListener('click', () => {
        if (playing) {
            stop();
            banner();
            return;
        }
        playing = true;
        follow = false;
        display(index() === frames.length - 1 ? frames[0] : frames[index()]);
    });
    async function poll() {
        try {
            ({ frames } = await api(prefix + '/' + id));
            await display(follow ? frames.at(-1) : frames.find((f) => f.id === selected) || frames[0]);
        } catch (error) {
            if (error.status === 404) {
                expired = true;
                gen++;
                stop();
                cancelAnimationFrame(anim);
                frames = [];
                follow = true;
                banner();
                cv.hidden = true;
                cv.width = 1280;
                $('audienceTitle').textContent = t('劇場已關閉');
                status.textContent = error.message;
            } else status.textContent = t('連線中斷，正在重連。');
        }
        if (!expired) setTimeout(poll, document.hidden ? 10_000 : 2200);
    }
    banner();
    if (/^[a-f0-9]{48}$/.test(id)) await poll();
    else status.textContent = t('玩家連結無效。');
}
