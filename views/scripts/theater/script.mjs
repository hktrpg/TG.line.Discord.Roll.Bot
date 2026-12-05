import { labelText as t } from './locale.mjs';
import { $, run } from './ui.mjs';

// Split long lines at the dialogue layer's limit without cutting UTF-16 surrogate pairs.
export function parseCues(script, narrator) {
    const cues = [];
    for (const line of script.split(/\r?\n/)) {
        const content = line.trim();
        if (!content) continue;
        const match = /^([^：:\n]{1,40})[：:]\s*(?!\/\/)(.+)$/u.exec(content);
        const speaker = match ? match[1].trim() : narrator;
        let text = '';
        for (const ch of match ? match[2] : content) {
            if (text.length + ch.length > 180) {
                cues.push({ speaker, text });
                text = '';
            }
            text += ch;
        }
        if (text) cues.push({ speaker, text });
    }
    return cues;
}

export function initScript({ current, edits, changed, finishEdit, apply, publish }) {
    const source = $('scriptText'),
        list = $('cueList'),
        filter = $('cueFilter');
    let cues = [],
        scene,
        publishing = false;
    function buttons() {
        $('showCue').disabled = list.selectedIndex < 0;
        $('publishCue').disabled = publishing || list.selectedIndex < 0;
        $('nextCue').disabled = (current().cueIndex ?? -1) + 1 >= cues.length;
    }
    function options(preferred) {
        const query = filter.value.trim().toLocaleLowerCase();
        const rows = [];
        for (const [i, cue] of cues.entries()) {
            const title = cue.speaker + ' · ' + cue.text;
            if (title.toLocaleLowerCase().includes(query)) rows.push(new Option(i + 1 + '. ' + title, i));
        }
        list.replaceChildren(...rows);
        list.value = String(preferred);
        if (list.selectedIndex < 0 && rows.length > 0) list.selectedIndex = 0;
        buttons();
    }
    function refresh() {
        const next = current(),
            switched = scene !== next;
        scene = next;
        if (switched) filter.value = '';
        if (source.value !== (scene.script ?? '')) source.value = scene.script ?? '';
        cues = parseCues(source.value, t('旁白'));
        options(scene.cueIndex ?? 0);
    }
    source.addEventListener('input', () => {
        const old = scene.script ?? '',
            previous = scene.cueIndex ?? -1,
            editing = scene;
        if (old === source.value) return;
        edits.before(source, () => (editing.script ?? '') === old && (editing.cueIndex ?? -1) === previous);
        scene.script = source.value;
        scene.cueIndex = -1;
        refresh();
        changed();
    });
    source.addEventListener('blur', () => finishEdit(source));
    filter.addEventListener('input', () => options(list.value));
    list.addEventListener('change', buttons);
    function show(index) {
        if (!cues[index]) return false;
        apply(cues[index], index);
        return true;
    }
    $('showCue').addEventListener(
        'click',
        run(() => show(Number(list.value))),
    );
    $('nextCue').addEventListener(
        'click',
        run(() => show((scene.cueIndex ?? -1) + 1)),
    );
    $('publishCue').addEventListener(
        'click',
        run(async () => {
            if (publishing || list.selectedIndex < 0) return;
            publishing = true;
            buttons();
            try {
                if (show(Number(list.value))) await publish();
            } finally {
                publishing = false;
                buttons();
            }
        }),
    );
    return refresh;
}
