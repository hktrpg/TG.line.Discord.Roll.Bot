'use strict';

const express = require('express');
const { once } = require('node:events');
const { parseImport } = require('../modules/session-log/import');
const { registerSessionLogRoutes } = require('../modules/session-log/session-log-routes');
const { createWorkFromImport } = require('../modules/session-log/import-jobs');

const source = 'discord_export';
const messages = [{ contact: 'hello', userName: 'Alice', isbot: false, timestamp: 1 }];
const event = { type: 'say', name: 'Alice', text: 'hello' };

test('Discord adapter reports the speaker of a single message', () => {
    expect(parseImport(source, { messages })).toMatchObject({ events: [event], playerNames: ['Alice'] });
});

test('Discord preview, import, readback and shared job conversion agree', async () => {
    const user = { discordId: 'user', userName: 'Alice' };
    const docs = new Map();
    const schema = {
        accountPW: { findOne: () => ({ lean: async () => ({ ...user, id: user.discordId }) }) },
        sessionLog: {
            findOne: () => ({ select: () => ({ lean: async () => null }) }),
            create: async data => {
                const doc = { ...data, _id: String(docs.size + 1).padStart(24, '0') };
                docs.set(doc._id, structuredClone(doc));
                return doc;
            },
            findById: id => ({ lean: async () => docs.get(id) }),
        },
    };
    const www = express();
    registerSessionLogRoutes({ www, schema, security: { verifyToken: () => user }, checkRateLimit: () => false });
    const server = www.listen(0, '127.0.0.1');
    await once(server, 'listening');
    async function request(path, status, method = 'POST') {
        const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/session-logs/' + path, {
            method,
            headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
            body: method === 'POST' ? JSON.stringify({ source, messages, originality: 'original' }) : undefined,
        });
        expect(response.status).toBe(status);
        return response.json();
    }
    try {
        expect(await request('preview', 200)).toMatchObject({
            eventCount: 1, sampleEvents: [event], playerNames: ['Alice'],
        });
        const { id } = await request('import', 201);
        const expected = { events: [event], playerNames: ['Alice'], messageCount: 1 };
        expect(await request(id, 200, 'GET')).toMatchObject(expected);
        const job = await createWorkFromImport(schema, user, source, { messages });
        expect(job.doc).toMatchObject(expected);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
