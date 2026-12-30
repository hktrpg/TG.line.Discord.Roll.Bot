'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('security startup appends only missing keys once and never reimports AI credentials', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hktrpg-security-init-'));
    const file = path.join(dir, '.env');
    const source = '\uFEFF# keep\r\nSALT=old\r\nOPENAI_SECRET_1=blocked\r\nCRYPTO_SECRET=demo\r\nOTHER=1\r\nOTHER=2';
    fs.writeFileSync(file, source);
    const previous = process.env;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { API_SECRET: 'externally-supplied-demo' };
    try {
        jest.isolateModules(() => {
            jest.doMock('../utils/env/defaults', () => {
                const actual = jest.requireActual('../utils/env/defaults');
                return { ensureDefaults: (_file, factories, _env, optional) => {
                    const created = actual.ensureDefaults(file, factories, env, optional);
                    process.env = { ...previous, ...env };
                    return created;
                } };
            });
            const security = require('../utils/security');
            const after = fs.readFileSync(file, 'utf8');
            expect(after.startsWith(source + '\r\n')).toBe(true);
            expect(after).not.toContain('externally-supplied-demo');
            expect(env.SALT).toBe('old');
            expect(env.OPENAI_SECRET_1).toBeUndefined();
            expect(env.CRYPTO_SECRET).toBe('demo');
            expect(env.JWT_SECRET).toHaveLength(64);
            expect(env.SESSION_SECRET).toHaveLength(64);
            expect(env.ENCRYPTION_KEY).toHaveLength(44);
            expect(warn.mock.calls.flat().join(' ')).not.toContain('old');
            security.ensureEnvironmentKeys();
            expect(fs.readFileSync(file, 'utf8')).toBe(after);
        });
    } finally {
        process.env = previous;
        jest.dontMock('../utils/env/defaults');
        warn.mockRestore();
        fs.unlinkSync(file);
        fs.rmdirSync(dir);
    }
});
