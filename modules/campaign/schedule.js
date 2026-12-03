'use strict';

const { check, field } = require('./domain');

function sessionSchedule(body) {
    const date = field(body.date, 10);
    check(
        /^\d{4}-\d\d-\d\d$/.test(date) &&
            !Number.isNaN(Date.parse(date)) &&
            new Date(date).toISOString().slice(0, 10) === date,
        400,
        '日期無效'
    );
    const startTime = field(body.startTime, 5, false);
    check(!startTime || /^([01]\d|2[0-3]):[0-5]\d$/.test(startTime), 400, '開團時間無效');
    return { date, startTime };
}

async function nextSessions(collection, campaignIds, now = new Date()) {
    if (campaignIds.length === 0) return new Map();
    const hongKong = new Date(now.getTime() + 8 * 3_600_000).toISOString();
    const date = hongKong.slice(0, 10);
    const time = hongKong.slice(11, 16);
    const rows = await collection
        .aggregate([
            {
                $match: {
                    campaign: { $in: campaignIds },
                    date: { $gte: date },
                    $or: [
                        { date: { $gt: date } },
                        { startTime: { $in: [null, ''] } },
                        { startTime: { $gte: time } }
                    ]
                }
            },
            {
                $project: {
                    campaign: 1,
                    title: 1,
                    date: 1,
                    startTime: { $ifNull: ['$startTime', ''] },
                    sortTime: { $cond: [{ $gt: ['$startTime', ''] }, '$startTime', '24:00'] }
                }
            },
            { $sort: { date: 1, sortTime: 1, _id: 1 } },
            {
                $group: {
                    _id: '$campaign',
                    session: {
                        $first: {
                            _id: '$_id',
                            title: '$title',
                            date: '$date',
                            startTime: '$startTime'
                        }
                    }
                }
            }
        ])
        .toArray();
    return new Map(rows.map((row) => [row._id, row.session]));
}

// Existing date-only sessions predate schedule revisions.
function scheduleFilter(scene, revision) {
    check(Number.isSafeInteger(revision) && revision >= 0, 400, '請提供場次版本');
    return { _id: scene._id, scheduleRevision: revision === 0 ? { $in: [null, 0] } : revision };
}

module.exports = { sessionSchedule, nextSessions, scheduleFilter };
