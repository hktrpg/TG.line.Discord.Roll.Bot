'use strict';

const { callbackify } = require('node:util');
const { MongoClient } = require('mongoose').mongo;

// Agenda 4.4 uses callbacks for index creation and shutdown, and reads
// ModifyResult.value when locking or saving a job. Adapt just its collection,
// leaving Mongoose and the driver's prototypes untouched.
function agendaCollection(collection) {
    const updateMany = collection.updateMany.bind(collection);
    const unlock = callbackify(updateMany);
    return {
        createIndex: callbackify(collection.createIndex.bind(collection)),
        deleteMany: collection.deleteMany.bind(collection),
        find: collection.find.bind(collection),
        findOne: collection.findOne.bind(collection),
        insertOne: collection.insertOne.bind(collection),
        findOneAndUpdate(filter, update, options) {
            return collection.findOneAndUpdate(filter, update, { ...options, includeResultMetadata: true });
        },
        updateMany(filter, update, optionsOrCallback) {
            if (typeof optionsOrCallback === 'function') return unlock(filter, update, optionsOrCallback);
            return updateMany(filter, update, optionsOrCallback);
        }
    };
}

async function connectAgenda(agenda, uri, options) {
    // Never pass db.address to Agenda 4. Its built-in connector requires the
    // obsolete callback-based MongoClient.connect, including for SRV lookups.
    const client = await MongoClient.connect(uri, options);
    try {
        const db = client.db();
        await new Promise((resolve, reject) => {
            agenda.mongo({
                collection: name => agendaCollection(db.collection(name))
            }, 'agendaAtHKTRPG', error => error ? reject(error) : resolve());
        });
        // Agenda.close() owns this dedicated pool, as with its built-in connector.
        agenda._db = client;
    } catch (error) {
        await client.close();
        throw error;
    }
}

module.exports = { connectAgenda };
