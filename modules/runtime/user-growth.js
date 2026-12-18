'use strict';

// Each platform hashes its own account identifier. The earliest record wins if
// concurrent welcome messages produced duplicate rows in an older database.
async function readUserGrowth(model, previousMonth, now = new Date()) {
    if (!model?.aggregate) return null;
    const currentStart = new Date(previousMonth.end.getTime() + 1);
    const since = date => ({ $sum: { $cond: [{ $gte: ['$first', date] }, 1, 0] } });
    try {
        return await model.aggregate([
            { $match: { userID: { $type: 'string', $ne: '' } } },
            { $project: {
                platform: { $toLower: { $trim: { input: { $ifNull: ['$botname', ''] } } } },
                userID: 1,
                created: { $cond: [{ $eq: [{ $type: '$_id' }, 'objectId'] }, { $toDate: '$_id' }, null] },
            } },
            { $match: { $or: [{ created: null }, { created: { $lte: now } }] } },
            { $group: { _id: { platform: '$platform', user: '$userID' },
                first: { $min: '$created' }, missing: { $max: { $eq: ['$created', null] } } } },
            { $group: { _id: '$_id.platform', total: { $sum: 1 }, current: since(currentStart),
                sincePrevious: since(previousMonth.start), missing: { $max: '$missing' } } },
        ]).option({ maxTimeMS: 3000 });
    } catch (error) {
        console.warn('[admin state] first-use counts unavailable:', error.name);
        return null;
    }
}

const labels = new Map(Object.entries({ discord: 'Discord', telegram: 'Telegram', line: 'LINE',
    whatsapp: 'WhatsApp', www: 'WWW', plurk: 'Plurk' }));
const fmt = n => n.toLocaleString('en-US');

function userGrowthLines(rows, t) {
    const key = name => t('admin.state_report.users_' + name);
    const header = count => t('admin.state_report.users', { count });
    if (!rows) return [header(key('unavailable'))];
    const empty = () => ({ total: 0, current: 0, sincePrevious: 0, missing: false });
    const all = empty();
    const platforms = new Map();
    for (const row of rows) {
        const label = labels.get(row._id) || key('other');
        if (!platforms.has(label)) platforms.set(label, empty());
        for (const counts of [all, platforms.get(label)]) {
            counts.total += row.total;
            counts.current += row.current;
            counts.sincePrevious += row.sincePrevious;
            counts.missing ||= row.missing;
        }
    }

    const delta = (added, base) => {
        const rate = base ? '+' + (100 * added / base).toFixed(2) + '%' : '—';
        return fmt(base + added) + ' (+' + fmt(added) + ', ' + rate + ')';
    };
    const months = counts => {
        if (counts.missing) return fmt(counts.total) + ' · ' + key('missing_dates');
        const { total, current, sincePrevious } = counts;
        return delta(current, total - current) + ' / ' + delta(sincePrevious - current, total - sincePrevious);
    };
    const ordered = [...platforms].sort(([a, x], [b, y]) => y.total - x.total || a.localeCompare(b));
    return [
        header(fmt(all.total)),
        key('basis'),
        key('mtd') + ' / ' + key('last_month'),
        months(all),
        ...ordered.map(([name, counts]) => name + ' ' + months(counts)),
    ];
}

module.exports = { readUserGrowth, userGrowthLines };
