import { titleStyles, titlePositions } from './geometry.mjs';
import { labelText as t } from './locale.mjs';

const palettes = {
    glass: ['#191525cf', '#baa1cb88', '#fff', '✧'],
    cinema: ['#0c0b0ee6', '#c2a171', '#fbe6bc', '◆'],
    paper: ['#f4e4c9f5', '#d0aa71', '#493020', '✦'],
    neon: ['#12092ce6', '#69faec', '#90fff4', '◈'],
    stamp: ['#9a2934ee', '#ffd3b1', '#fff6e4', '印'],
    outline: ['#18162577', '#ffffffcc', '#fff', ''],
    plain: ['transparent', null, '#fff', ''],
    ribbon: ['#514280ec', null, '#fff', '✦'],
};

export function drawTitle(c, scene, width, height, font) {
    const style = scene.titleStyle || 'glass';
    if (style === 'none') return;
    const [fill, stroke, ink, mark] = palettes[style];
    const [row, col] = (scene.titlePosition || 'top-left').split('-');
    c.save();
    const size = scene.titleSize || 22;
    c.font = (style === 'glass' ? '500 ' : 'bold ') + size + 'px ' + font;
    const inset = mark ? 44 : 16;
    const w = Math.min(width - 62, 560, c.measureText(scene.name).width + inset + 21);
    const h = size + 20;
    const x = col === 'left' ? 31 : col === 'right' ? width - w - 31 : (width - w) / 2;
    c.translate(x, row === 'top' ? 30 : height - h - 30);
    c.beginPath();
    c.roundRect(0, 0, w, h, style === 'glass' ? h / 2 : 3);
    c.fillStyle = fill;
    c.fill();
    if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = 1.5;
        c.stroke();
    }
    if (style === 'ribbon') {
        c.fillStyle = '#c9afff';
        c.fillRect(0, 0, 5, h);
    }
    if (style === 'plain' || style === 'neon') {
        c.shadowBlur = 7;
        c.shadowColor = style === 'plain' ? 'black' : ink;
    }
    c.textBaseline = 'middle';
    c.fillStyle = style === 'glass' ? '#ddbdff' : ink;
    if (mark) c.fillText(mark, 13, h / 2 + 1, 24);
    c.fillStyle = scene.titleColor || ink;
    c.fillText(scene.name, inset, h / 2 + 1, w - inset - 12);
    c.restore();
}

export const titleOptions = {
    titleStyle: [
        titleStyles,
        ['夜幕玻璃', '電影金邊', '羊皮紙', '霓虹', '朱印', '白色線框', '純文字', '緞帶', '隱藏'],
    ],
    titlePosition: [titlePositions, ['左上', '中上', '右上', '左下', '中下', '右下']],
};
export function initTitles({ current, edit, rename }) {
    const controls = document.querySelector('#titleControls');
    for (const [key, [values, labels]] of Object.entries(titleOptions)) {
        const select = controls.querySelector('#' + key);
        for (const [i, value] of values.entries()) select.add(new Option(t(labels[i]), value));
    }
    controls.addEventListener('change', ({ target }) => {
        const value = target.id === 'titleSize' ? Number(target.value) : target.value;
        edit(current(), { [target.id]: value });
    });
    document.querySelector('#sceneName').addEventListener('click', () => rename(current()));
    document
        .querySelector('#resetColor')
        .addEventListener('click', () => edit(current(), { titleColor: undefined }));
    return () => {
        const scene = current();
        for (const [key, value] of Object.entries({
            titleStyle: 'glass',
            titlePosition: 'top-left',
            titleSize: 22,
            titleColor: '#ffffff',
        }))
            controls.querySelector('#' + key).value = scene[key] ?? value;
    };
}
