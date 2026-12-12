import assert from 'node:assert/strict';
import { createHistory } from '../../views/scripts/theater/history.mjs';
import { example, isSceneImage, layer, valid } from '../../views/scripts/theater/scene.mjs';
globalThis.matchMedia = () => ({ matches: false });
const { parseCues } = await import('../../views/scripts/theater/script.mjs');
const { sceneFile } = await import('../../views/scripts/theater/scene-library.mjs');

let value = 0;
const edits = createHistory(() => value, 2);
const restore = (redo) =>
    edits.restore(
        redo,
        async () => {},
        (v) => {
            value = v;
        },
    );
const edit = (n) => {
    edits.before();
    value = n;
};
const gesture = {};
edits.before(gesture, () => value === 0);
value = 1;
edits.before(gesture, () => value === 1);
value = 2;
await restore(false);
assert.equal(value, 0);
assert.ok(!edits.canUndo);
await restore(true);
assert.equal(value, 2);
edit(3);
await restore(false);
edits.before(gesture, () => value === 2);
value = 3;
value = 2;
edits.finish(gesture);
assert.ok(edits.canRedo, 'A cancelled gesture must preserve redo.');
edit(5);
assert.ok(!edits.canRedo);
await assert.rejects(
    edits.restore(
        false,
        async () => {
            throw new Error('unreadable asset');
        },
        () => assert.fail(),
    ),
);
await restore(false);
assert.equal(value, 2, 'Failed restores must preserve the source record.');
edit(10);
edit(20);
edit(30);
await restore(false);
await restore(false);
assert.equal(value, 10);
assert.ok(!edits.canUndo);

const long = 'x'.repeat(179) + '🎲';
const cues = parseCues('角色：你好\r\n\nNarrator: OK\nhttps://example.com\n' + long, '旁白');
assert.deepEqual(cues.slice(0, 3), [
    { speaker: '角色', text: '你好' },
    { speaker: 'Narrator', text: 'OK' },
    { speaker: '旁白', text: 'https://example.com' },
]);
assert.equal(
    cues
        .slice(3)
        .map((c) => c.text)
        .join(''),
    long,
);
assert.equal(cues.at(-1).text, '🎲');
const project = example(),
    scene = project.scenes[0];
assert.ok(valid(project), 'Legacy projects without scripts remain valid.');
scene.script = '私下提示';
scene.cueIndex = -1;
const id = 'model-00000000-0000-4000-8000-000000000001',
    unused = 'img-00000000-0000-4000-8000-000000000002';
project.assets[id] = 'data:model/obj;base64,YQ==';
project.assets[unused] = 'data:image/webp;base64,YQ==';
scene.layers.push(layer('model', { asset: id, yaw: 28, pitch: -15 }));
const saved = sceneFile(project, scene);
assert.ok(valid(saved));
assert.deepEqual(Object.keys(saved.assets), [id]);
assert.equal(saved.scenes[0].script, scene.script);
scene.layers.at(-1).yaw = 92;
assert.equal(saved.scenes[0].layers.at(-1).yaw, 28);
saved.scenes[0].layers.at(-1).pitch = 91;
assert.ok(!valid(saved));
saved.scenes[0].layers.at(-1).pitch = 0;
delete saved.assets[id];
assert.ok(!valid(saved));

const styled = example();
const first = styled.scenes[0];
Object.assign(first, {
    ratio: '9:16',
    titleStyle: 'neon',
    titlePosition: 'top-right',
    titleColor: '#8caafe',
});
first.layers.push(
    layer('dice', {
        style: 1,
        display: 'physical',
        dice: [{ value: 3, sides: 6 }],
        text: '3',
        showText: false,
        showBackground: false,
        showTitle: false,
        rotation: 90,
        skew: 12,
        warp: -16,
        flipY: true,
    }),
);
assert.ok(valid(styled));
const die = first.layers.at(-1);
for (const [key, value] of Object.entries({
    secret: true,
    sceneImage: 'yes',
    skew: 90,
    warp: Infinity,
    blend: 'invalid',
    locked: 1,
})) {
    const copy = structuredClone(styled);
    copy.scenes[0].layers.at(-1)[key] = value;
    assert.ok(!valid(copy), key);
}
assert.equal(die.dice[0].value, 3);
first.ratio = '3:0';
assert.ok(!valid(styled));

assert.ok(isSceneImage(layer('background', { asset: 'library' })));
assert.ok(isSceneImage(layer('raster', { asset: id, sceneImage: true })));
assert.ok(!isSceneImage(layer('raster', { asset: id })));
assert.ok(!isSceneImage(die));

const { cornerScale } = await import('../../views/scripts/theater/transform.mjs');
const { hkCommand, publicRoll, recallResult } = await import('../../views/scripts/theater/roll.mjs');
const { rollFrame } = await import('../../views/scripts/theater/share.mjs');
const center = { x: 40, y: 70 },
    anchor = { x: 60, y: 50 },
    corner = { x: 20, y: 90 };
assert.deepEqual(cornerScale(center, anchor, corner, -20, 20, 100), { scale: 150, x: 30, y: 80 });
assert.deepEqual(cornerScale(center, anchor, corner, -80, 80, 100), { scale: 200, x: 20, y: 90 });
for (const prefix of ['dr', 'DDR', 'ddDr']) {
    assert.deepEqual(hkCommand('  ' + prefix + '   1d6 '), { command: '1d6', secret: true });
}
assert.deepEqual(hkCommand('dragon'), { command: 'dragon', secret: false });
assert.deepEqual(hkCommand('dr'), { command: '', secret: true });
assert.equal(publicRoll({ secret: true, text: 'private' }), null);
assert.equal(rollFrame({ ...die, secret: true }), null);
assert.equal(rollFrame(layer('note')), null);
const options = { style: 1, display: 'physical', showBackground: false, showTitle: false, showText: false };
const publicDie = publicRoll({ text: '3', dice: die.dice }, options);
const snapshot = rollFrame(publicDie);
assert.equal(snapshot.layers.length, 1);
assert.equal(snapshot.titleStyle, 'none');
assert.deepEqual(snapshot.layers[0], { ...publicDie, x: 640, y: 360, scale: 200 });
assert.equal(publicDie.scale, 100);
const transformed = {
    ...publicDie,
    name: 'private layer label',
    opacity: 0,
    visible: false,
    rotation: 90,
    warp: 23,
    x: 17,
};
assert.deepEqual(rollFrame(transformed), snapshot);
const old = recallResult({ kind: 'roll', text: 'Old text' });
assert.equal(old.display, 'text');
assert.deepEqual(old.dice, []);
assert.equal(old.text, 'Old text');
assert.equal(recallResult({ kind: 'send', text: 'channel' }), null);
assert.equal(recallResult({ kind: 'roll', secret: true }), null);
assert.equal(recallResult({ kind: 'roll', roll: { secret: true } }), null);
const recalled = recallResult({
    kind: 'roll',
    text: '3',
    date: '2026-12-01',
    roll: { dice: die.dice, ...options },
});
assert.deepEqual(recalled, { text: '3', date: '2026-12-01', dice: die.dice, ...options });

const { titleStyles, titlePositions } = await import('../../views/scripts/theater/title.mjs');
const titles = example();
for (const titleStyle of titleStyles) {
    for (const titlePosition of titlePositions) {
        Object.assign(titles.scenes[0], { titleStyle, titlePosition });
        assert.ok(valid(titles));
    }
}
titles.scenes[0].titleStyle = 'unknown';
assert.ok(!valid(titles));

const { layerSelection, pickLayer, reorderStack, positions, translated, aligned, clipboardLayers } =
    await import('../../views/scripts/theater/layer-stack.mjs');
const initial = layerSelection(3);
const pair = pickLayer(initial, 1, { toggle: true });
assert.deepEqual(pair.indices, [1, 3]);
assert.deepEqual(initial.indices, [3]);
assert.deepEqual(pickLayer(pair, 1, { toggle: true }), initial);
const range = pickLayer(initial, 0, { range: true });
assert.deepEqual(range.indices, [0, 1, 2, 3]);
assert.deepEqual(pickLayer(range, 2, { range: true }).indices, [2, 3]);
assert.deepEqual(layerSelection(-1).indices, []);
const stack = Array.from({ length: 5 }, (_, index) => ({ index }));
const moved = reorderStack(stack, pair, 'front');
assert.deepEqual(
    moved.layers.map((l) => l.index),
    [0, 2, 4, 1, 3],
);
assert.deepEqual(moved.selection, layerSelection(3, [3, 4]));
assert.equal(reorderStack(moved.layers, moved.selection, 'up'), null);
assert.deepEqual(
    reorderStack(stack, range, 'up').layers.map((l) => l.index),
    [4, 0, 1, 2, 3],
);
assert.deepEqual(
    reorderStack(stack, pair, 0).layers.map((l) => l.index),
    [1, 3, 0, 2, 4],
);
assert.deepEqual(
    stack.map((l) => l.index),
    [0, 1, 2, 3, 4],
);
stack[3].locked = true;
assert.equal(reorderStack(stack, pair, 'back'), null);

const members = [
    { x: 10, y: 200 },
    { x: 400, y: 670 },
];
const starts = positions(members);
const movedPoints = translated(starts, -600, 300);
assert.deepEqual(
    movedPoints.map(({ x, y }) => [x, y]),
    [
        [0, 250],
        [390, 720],
    ],
);
assert.deepEqual(translated(starts, 0, 0), starts);

const rectangles = [100, 200, 500].map((x) => ({
    layer: { x: x * 2, y: 360 },
    frame: { edge: (u, side) => ({ x: x + 20 * u, y: 320 + 80 * side }) },
}));
const coordinates = (action) => aligned(rectangles, action, 640, 720).map((v) => v.x);
assert.deepEqual(coordinates('left'), [200, 200, 200]);
assert.deepEqual(coordinates('centerX'), [600, 600, 600]);
assert.deepEqual(coordinates('right'), [1000, 1000, 1000]);
assert.deepEqual(coordinates('spaceX'), [200, 600, 1000]);
assert.equal(aligned([rectangles[0]], 'right', 640, 720)[0].x, 1240);
assert.equal(aligned([rectangles[0]], 'top', 640, 720)[0].y, 40);
assert.deepEqual(aligned(rectangles.slice(0, 2), 'spaceX', 640, 720), []);
rectangles[0].layer.locked = true;
assert.deepEqual(coordinates('left'), []);

const source = { layer: layer('portrait', { asset: unused }), data: 'shared-image' };
const copies = clipboardLayers([source, source], { [unused]: 'different-image' });
assert.equal(Object.keys(copies.assets).length, 1);
assert.equal(copies.items[0].asset, copies.items[1].asset);
assert.notEqual(copies.items[0].asset, unused);
assert.equal(source.layer.asset, unused);
assert.notEqual(copies.items[0], copies.items[1]);

const { mediaCommands, pauseMedia, validMedia } = await import('../../views/scripts/theater/media.mjs');
const { captionLayer, transferData, filePart } = await import('../../views/scripts/theater/imports.mjs');
const videoId = 'video-00000000-0000-4000-8000-000000000001';
const audioId = 'audio-00000000-0000-4000-8000-000000000001';
const mediaProject = example();
const mediaScene = mediaProject.scenes[0];
mediaProject.assets[videoId] = 'data:video/webm;base64,AAAA';
mediaProject.assets[audioId] = 'data:audio/mpeg;base64,AAAA';
const caption = captionLayer('https://example.com/');
const clip = layer('video', { asset: videoId, fill: true });
const song = layer('audio', { asset: audioId });
mediaScene.layers.push(clip, song, caption);
assert.equal(isSceneImage(song), false);
assert.ok(valid(mediaProject));
assert.ok(valid(sceneFile(mediaProject, mediaScene)));
assert.equal(validMedia(videoId, mediaProject.assets[audioId]), false);
assert.equal(validMedia(audioId, 'https://example.com/track.mp3'), false);
assert.equal(validMedia(videoId, 'data:video/html;base64,AAAA'), false);
assert.equal(validMedia(audioId, 'data:audio/mpeg;base64,AAA:AAA'), false);
clip.asset = audioId;
assert.equal(valid(mediaProject), false);
clip.asset = videoId;
caption.speed = 241;
assert.equal(valid(mediaProject), false);
caption.speed = 90;
caption.color = 'url(test)';
assert.equal(valid(mediaProject), false);
assert.throws(() => captionLayer('z'.repeat(2001)));
assert.deepEqual(
    transferData({ files: [], getData: (k) => (k === 'text/uri-list' ? 'https://example.com/' : '') }),
    { text: 'https://example.com/' },
);
assert.equal(transferData({ files: [], getData: () => '' }), null);
const file = new File(['local cue'], 'speech.txt', { type: 'text/plain' });
assert.deepEqual(transferData({ files: [file], getData: () => 'also text' }), { files: [file] });
const fileCaption = await filePart(file);
assert.equal(fileCaption.layer.text, 'local cue');
await assert.rejects(filePart(new File(['test'], 'unknown.xyz')));
await assert.rejects(filePart({ name: 'big.mp4', size: 13 * 1024 ** 2 }));
const fakePlayer = {
    currentTime: 2,
    duration: 4,
    muted: true,
    paused: true,
    play() {
        this.paused = false;
    },
    pause() {
        this.paused = true;
    },
};
const cmd = mediaCommands(fakePlayer);
cmd.l();
assert.equal(fakePlayer.currentTime, 4);
cmd.j();
assert.equal(fakePlayer.currentTime, 0);
cmd.m();
assert.equal(fakePlayer.muted, false);
cmd.k();
const resources = new Map([[videoId, fakePlayer]]);
pauseMedia(resources, [clip]);
assert.equal(fakePlayer.paused, false);
pauseMedia(resources, [{ ...clip, visible: false }]);
assert.equal(fakePlayer.paused, true);
cmd.k();
pauseMedia(resources);
assert.equal(fakePlayer.paused, true);

const { layerStyle } = await import('../../views/scripts/theater/layer-style.mjs');
const dicePresentation = layerStyle(die);
assert.equal('text' in dicePresentation.details, false);
assert.equal('dice' in dicePresentation.details, false);
assert.equal(dicePresentation.details.style, die.style);
const subtitleStyle = layerStyle(captionLayer('preserve me'));
assert.equal(subtitleStyle.details.size, 36);
assert.equal('text' in subtitleStyle.details, false);
