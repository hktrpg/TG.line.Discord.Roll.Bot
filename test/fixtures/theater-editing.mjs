import assert from 'node:assert/strict';
import { createHistory } from '../../views/scripts/theater/history.mjs';
import { example, layer, valid } from '../../views/scripts/theater/scene.mjs';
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
