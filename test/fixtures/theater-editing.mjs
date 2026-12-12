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

{
    const { raiseAtPoint } = await import('../../views/scripts/theater/layer-tools.mjs');
    const hits = { indices: [1, 0], title: false };
    const stack = [layer('background'), layer('portrait'), layer('note', { locked: true }), layer('dialogue')];
    const moves = [];
    const editor = {
        busy: () => false,
        layers: () => stack,
        layersAt: () => hits,
        reorder: (from, to) => moves.push([from, to]),
    };
    const primary = { button: 0 };
    raiseAtPoint(editor, primary);
    raiseAtPoint(editor, { button: 2 });
    raiseAtPoint({ ...editor, busy: () => true }, primary);
    hits.title = true;
    raiseAtPoint(editor, primary);
    hits.title = false;
    for (const indices of [[], [0], [2, 1], [3, 1]]) {
        hits.indices = indices;
        raiseAtPoint(editor, primary);
    }
    assert.deepEqual(moves, [[1, 3]], 'Only raise the foremost editable object at the pointer.');

    hits.indices = [1, 0];
    const actions = [];
    const multiEditor = {
        ...editor,
        picking: () => false,
        selection: () => ({ indices: [1], active: 1 }),
        reorder: (action) => actions.push(action),
    };
    raiseAtPoint(multiEditor, primary);
    raiseAtPoint(multiEditor, { ...primary, shiftKey: true });
    raiseAtPoint({ ...multiEditor, picking: () => true }, primary);
    raiseAtPoint({ ...multiEditor, selection: () => ({ indices: [0, 1], active: 1 }) }, primary);
    assert.deepEqual(actions, ['front']);
}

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
