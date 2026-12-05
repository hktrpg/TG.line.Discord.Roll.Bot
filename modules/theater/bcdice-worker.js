'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { DynamicLoader } = require('bcdice');

(async () => {
    const system = await new DynamicLoader().dynamicLoad(workerData.system);
    const result = system.eval(workerData.command);
    if (!result?.text || result.text.length > 2000) return parentPort.postMessage(null);
    parentPort.postMessage({
        text: result.text,
        secret: Boolean(result.secret),
        dice: result.rands.slice(0, 20).map(([value, sides]) => ({ sides, value })),
        count: result.rands.length,
    });
})().catch(() => parentPort.postMessage(null));
