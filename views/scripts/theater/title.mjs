import { labelText as t } from './locale.mjs';

const themes = {
    glass: { label: '夜幕玻璃', fill: '#191525cf', stroke: '#baa1cb88', ink: '#ffffff', mark: '✧' },
    cinema: { label: '電影金邊', fill: '#0c0b0ee6', stroke: '#c2a171', ink: '#fbe6bc', mark: '◆' },
    paper: { label: '羊皮紙', fill: '#f4e4c9f5', stroke: '#d0aa71', ink: '#493020', mark: '✦' },
    neon: { label: '霓虹', fill: '#12092ce6', stroke: '#69faec', ink: '#90fff4', mark: '◈' },
    stamp: { label: '朱印', fill: '#9a2934ee', stroke: '#ffd3b1', ink: '#fff6e4', mark: '印' },
    outline: { label: '白色線框', fill: '#18162577', stroke: '#ffffffcc', ink: '#ffffff' },
    plain: { label: '純文字', fill: 'transparent', ink: '#ffffff' },
    ribbon: { label: '緞帶', fill: '#514280ec', ink: '#ffffff', mark: '✦' },
    terminal: { label: '終端機', fill: '#061c16f5', stroke: '#398560', ink: '#86ffc4', mark: '>_' },
    noir: { label: '黑色偵探', fill: '#100f12f2', ink: '#f9f1e6' },
    chronicle: { label: '古典卷宗', fill: '#482637f5', stroke: '#ebbf79', ink: '#ffdeac', mark: '❖' },
    frost: { label: '冰晶', fill: '#c7ebffee', stroke: '#edfbff', ink: '#163856', mark: '❄' },
    none: { label: '隱藏' },
};
export const titleStyles = Object.keys(themes);
export const titlePositions = [
    'top-left',
    'top-center',
    'top-right',
    'bottom-left',
    'bottom-center',
    'bottom-right',
];

export function drawTitle(c, scene, width, height, font) {
    const style = scene.titleStyle || 'glass';
    if (style === 'none') return;
    const { fill, stroke, ink, mark } = themes[style];
    const [row, col] = (scene.titlePosition || 'top-left').split('-');
    c.save();
    const size = scene.titleSize || 22;
    const family = style === 'terminal' ? 'monospace' : style === 'chronicle' ? 'serif' : font;
    c.font = (style === 'glass' ? '500 ' : 'bold ') + size + 'px ' + family;
    const inset = mark ? 44 : 16;
    const w = Math.min(width - 62, 560, c.measureText(scene.name).width + inset + 21);
    const h = size + 20;
    const x = col === 'left' ? 31 : col === 'right' ? width - w - 31 : (width - w) / 2;
    const y = row === 'top' ? 30 : height - h - 30;
    c.translate(x, y);
    c.beginPath();
    if (style === 'frost') {
        c.moveTo(12, 0);
        c.lineTo(w, 0);
        c.lineTo(w - 12, h);
        c.lineTo(0, h);
        c.closePath();
    } else c.roundRect(0, 0, w, h, style === 'glass' ? h / 2 : 3);
    c.fillStyle = fill;
    c.fill();
    if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = 1.5;
        c.stroke();
    }
    if (style === 'chronicle') {
        c.lineWidth = 0.75;
        c.strokeRect(4, 4, w - 8, h - 8);
    }
    if (style === 'noir') {
        c.fillStyle = '#ed4346';
        c.fillRect(0, 0, 6, h);
        c.fillRect(9, 0, 2, h);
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
    return { x, y, w, h };
}

export const titleOptions = {
    titleStyle: [titleStyles, titleStyles.map((key) => themes[key].label)],
    titlePosition: [titlePositions, ['左上', '中上', '右上', '左下', '中下', '右下']],
};
export function titleMenu(scene, edit, rename, customize) {
    const choice = (key, value, label, fallback) => [
        label,
        () => edit(scene, { [key]: value }),
        '',
        (scene[key] ?? fallback) === value,
    ];
    const options = Object.entries(titleOptions).map(([key, [values, labels]]) => [
        key === 'titleStyle' ? '樣式' : '位置',
        values.map((value, n) => choice(key, value, labels[n], values[0])),
    ]);
    return [
        ['重新命名', () => rename(scene)],
        ...options,
        ['字體大小', [16, 18, 22, 26, 30, 36, 42].map((size) => choice('titleSize', size, size + ' px', 22))],
        ['文字顏色', customize],
        [
            '重設場景標題',
            () =>
                edit(scene, {
                    titleStyle: 'glass',
                    titlePosition: 'top-left',
                    titleColor: undefined,
                    titleSize: 22,
                }),
        ],
    ];
}

function createSamples(controls, current, edit) {
    const samples = controls.querySelector('#titleSamples');
    for (const key of titleStyles) {
        if (key === 'none') continue;
        const sample = document.createElement('button');
        sample.type = 'button';
        sample.dataset.style = key;
        sample.title = t(themes[key].label);
        const canvas = document.createElement('canvas');
        canvas.width = 264;
        canvas.height = 112;
        canvas.setAttribute('aria-hidden', 'true');
        sample.append(canvas, sample.title);
        sample.addEventListener('click', () => edit(current(), { titleStyle: key }));
        samples.append(sample);
    }
    let lastName;
    return (scene) => {
        const characters = [...scene.name];
        const name = characters.length > 10 ? characters.slice(0, 9).join('') + '…' : scene.name;
        for (const sample of samples.children) {
            const key = sample.dataset.style;
            sample.setAttribute('aria-pressed', String(key === (scene.titleStyle || 'glass')));
            if (lastName === scene.name) continue;
            const canvas = sample.firstChild,
                ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            drawTitle(
                ctx,
                { name, titleStyle: key, titlePosition: 'top-center', titleSize: 32 },
                canvas.width,
                canvas.height,
                'sans-serif',
            );
        }
        lastName = scene.name;
    };
}

export function initTitles({ current, edit, rename }) {
    const controls = document.querySelector('#titleControls');
    const refreshSamples = createSamples(controls, current, edit);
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
        refreshSamples(scene);
        for (const [key, value] of Object.entries({
            titleStyle: 'glass',
            titlePosition: 'top-left',
            titleSize: 22,
            titleColor: themes[scene.titleStyle || 'glass'].ink || '#ffffff',
        }))
            controls.querySelector('#' + key).value = scene[key] ?? value;
    };
}
