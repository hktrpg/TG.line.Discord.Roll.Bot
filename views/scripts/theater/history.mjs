// A continuous edit (typing, dragging or a slider) occupies one history entry.
export function createHistory(capture, limit = 40) {
    const past = [],
        future = [];
    let pending;
    function push(stack, state) {
        stack.push(state);
        if (stack.length > limit) stack.shift();
        // Keep large replaced uploads from accumulating. Unchanged asset IDs share their data.
        const assets = new Set();
        let bytes = 0;
        for (let i = stack.length - 1; i >= 0; i--) {
            for (const [id, data] of Object.entries(stack[i].draft?.assets ?? {})) {
                if (!assets.has(id)) {
                    assets.add(id);
                    bytes += data.length;
                }
            }
            if (bytes > 40_000_000 && i < stack.length - 1) {
                stack.splice(0, i + 1);
                break;
            }
        }
    }
    function finish(key) {
        if (!pending || (key && pending.key !== key)) return;
        if (!pending.unchanged()) {
            push(past, pending.before);
            future.length = 0;
        }
        pending = null;
    }
    return {
        before(key, unchanged) {
            if (key && pending?.key === key) return;
            finish();
            if (key) pending = { key, before: capture(), unchanged };
            else {
                push(past, capture());
                future.length = 0;
            }
        },
        finish,
        get canUndo() {
            return past.length > 0 || Boolean(pending && !pending.unchanged());
        },
        get canRedo() {
            return future.length > 0 && (!pending || pending.unchanged());
        },
        async restore(redo, prepare, apply) {
            finish();
            const from = redo ? future : past,
                to = redo ? past : future;
            if (from.length === 0) return;
            const target = from.at(-1);
            const ready = await prepare(target);
            push(to, capture());
            from.pop();
            apply(target, ready);
        },
        clear() {
            past.length = 0;
            future.length = 0;
            pending = null;
        },
    };
}
