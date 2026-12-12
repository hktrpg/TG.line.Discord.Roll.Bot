import { labelText as t } from './locale.mjs';
import { node, button, run } from './ui.mjs';
import { mediaCommands } from './media.mjs';

function clock(seconds) {
    return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}
function slider(parent, name, limit, update) {
    const label = node('label', t(name)),
        control = node('input');
    control.type = 'range';
    control.max = limit;
    control.step = '0.01';
    control.addEventListener('input', () => update(control.valueAsNumber));
    label.append(control);
    parent.append(label);
    return control;
}
export function mediaControls(dest, el, signal) {
    const command = mediaCommands(el);
    const row = node('div', undefined, 'actions mediaControls');
    const play = button('', run(command.k)),
        mute = button('', command.m),
        loop = button(t('循環播放'), command.loop);
    row.append(play, mute, loop);
    dest.append(row);
    const seek = slider(dest, '播放位置', el.duration, (n) => {
        el.currentTime = n;
    });
    const stamp = node('span', undefined, 'rangeValue');
    seek.before(stamp);
    const volume = slider(dest, '音量', 1, (n) => {
        el.volume = n;
    });
    function refresh() {
        seek.value = el.currentTime;
        stamp.textContent = clock(el.currentTime) + ' / ' + clock(el.duration);
        volume.value = el.volume;
        play.textContent = t(el.paused ? '播放' : '暫停');
        mute.textContent = t(el.muted ? '取消靜音' : '靜音');
        loop.setAttribute('aria-pressed', el.loop);
    }
    for (const key of ['play', 'pause', 'timeupdate', 'volumechange', 'loopchange'])
        el.addEventListener(key, refresh, { signal });
    refresh();
}
