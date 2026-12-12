const { encryptExportPayloadBatched, decryptExportPayload, encryptExportPayload } = require('../modules/roll-worker/export-crypto');

test.each([0, 1, 9, 10, 11, 21, 1001])('round-trips %i messages with the existing v2g reader', async count => {
    const rows = Array.from({ length: count }, (_, timestamp) => ({
        timestamp, userName: '玩家', contact: '測試🎲,[]"\n' + timestamp,
        reply_to: { userName: 'KP', contact: 'reply' }
    }));
    const password = 'test-password';
    const payload = await encryptExportPayloadBatched(rows, password);
    expect(decryptExportPayload(payload, password)).toEqual(decryptExportPayload(encryptExportPayload(rows, password), password));
    expect(decryptExportPayload(payload, 'wrong')).toBeNull();
    expect(decryptExportPayload(payload.slice(0, -8), password)).toBeNull();
});
