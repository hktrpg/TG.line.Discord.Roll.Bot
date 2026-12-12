'use strict';

function createSanityModel(connection) {
    const { Schema } = connection.base;
    const check = new Schema({
        checkedAt: Date, formula: String, roll: Number, before: Number, after: Number
    }, { _id: false });
    const record = new Schema({
        // One atomic document per platform, group, channel override and owner.
        _id: String,
        botname: String, groupid: String, channelid: String, name: String,
        value: { type: Number, min: 0, max: 100 },
        revision: Number,
        history: [check]
    });
    record.index({ botname: 1, groupid: 1, channelid: 1, name: 1 });
    return connection.model('sanityRecord', record);
}

module.exports = { createSanityModel };
