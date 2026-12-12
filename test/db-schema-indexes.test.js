'use strict';

test('Mongoose registers the compound keys before model compilation', () => {
    const previous = process.env.mongoURL;
    process.env.mongoURL = 'mongodb://localhost/unused';
    const mongoose = new (require('mongoose').Mongoose)();
    mongoose.set('autoIndex', false);
    jest.spyOn(mongoose.Collection.prototype, 'createIndex').mockResolvedValue('fixture');
    jest.doMock('../modules/db/connector.js', () => ({ mongoose }));
    try {
        const models = require('../modules/db/schema');
        const indexes = name => models[name].schema.indexes();
        const unique = expect.objectContaining({ unique: true });
        expect(indexes('botLocale')).toContainEqual([{ scope: 1, scopeId: 1 }, unique]);
        expect(indexes('forwardedMessage')).toEqual(expect.arrayContaining([
            [{ userId: 1, fixedId: 1 }, unique],
            [{ userId: 1, sourceMessageId: 1 }, expect.any(Object)]
        ]));
        expect(indexes('trpgLevelSystemMember')).toEqual(expect.arrayContaining([
            [{ groupid: 1, userid: 1 }, expect.any(Object)],
            [{ groupid: 1, EXP: -1 }, expect.any(Object)]
        ]));
        expect(indexes('story')).toContainEqual([{ ownerID: 1, alias: 1 }, unique]);
        expect(indexes('firstTimeMessage')).toContainEqual([{ userID: 1, botname: 1 }, unique]);
        expect(indexes('myNameDefault')).toContainEqual([{ userID: 1, groupID: 1 }, unique]);
        expect(models.agendaAtHKTRPG.collection.name).toBe('agendaAtHKTRPG');
        expect(models.storyRun.schema.options.timestamps).toBe(true);
        expect(indexes('patreonMember').filter(([key]) => key.keyHash)).toHaveLength(1);
        const compound = {};
        for (const model of Object.values(models)) {
            if (!model.schema) continue;
            expect(model.schema.options.indexes).toBeUndefined();
            for (const [key, options] of model.schema.indexes()) {
                if (Object.keys(key).length < 2) continue;
                const entries = compound[model.collection.name] ??= [];
                entries.push(options.unique ? { key, unique: true } : { key });
            }
        }
        // A JSON comparison also checks field order inside each compound key.
        const plan = require('../scripts/compound-indexes-1049.json');
        expect(JSON.stringify(compound)).toBe(JSON.stringify(plan));
    } finally {
        jest.restoreAllMocks();
        if (previous === undefined) delete process.env.mongoURL;
        else process.env.mongoURL = previous;
    }
});
