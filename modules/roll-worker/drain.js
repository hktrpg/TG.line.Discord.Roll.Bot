'use strict';

// Count both the operation and its HTTP reply. A disconnected client alone does
// not mean the mutation has stopped. Only the first stop request owns the exit.
function createWorkerDrain() {
    let active = 0;
    let stopping = false;
    let finish;
    function enter(res) {
        if (stopping) return null;
        active++;
        let complete = false;
        let sent = res.destroyed;
        function release() {
            if (!complete || !sent) return;
            res.off('finish', onSent);
            res.off('close', onSent);
            active--;
            if (active === 0) finish?.();
        }
        function onSent() {
            sent = true;
            release();
        }
        res.once('finish', onSent);
        res.once('close', onSent);
        return () => {
            complete = true;
            release();
        };
    }
    function stop(timeoutMs, done) {
        if (stopping) return;
        stopping = true;
        if (active === 0) return done();
        const timer = setTimeout(() => {
            console.warn('[RollWorker] drain deadline reached, outcome unknown | pending=' + active);
            finish = null;
            done();
        }, timeoutMs);
        finish = () => {
            clearTimeout(timer);
            finish = null;
            done();
        };
    }
    return { enter, stop, get active() { return active; }, get stopping() { return stopping; } };
}

module.exports = { createWorkerDrain };
