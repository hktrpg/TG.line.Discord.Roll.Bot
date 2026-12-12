'use strict';

// Each array index is an offset from the minimum possible total.
// Use integer frequencies until the last step, including very rare outcomes.
function addDie(counts, sides) {
    let window = 0n;
    return Array.from({ length: counts.length + sides - 1 }, (_, index) => {
        window += (counts[index] || 0n) - (counts[index - sides] || 0n);
        return window;
    });
}

// Condition on how many dice show the highest face, then reuse the smaller problem.
function keepHighest(count, sides, keep, memo = new Map()) {
    if (sides === 1) return [1n];
    const key = [count, sides, keep].join('/');
    if (memo.has(key)) return memo.get(key);
    const counts = Array.from({ length: keep * (sides - 1) + 1 }, () => 0n);
    let combinations = 1n;
    for (let hits = 0; hits <= count; hits++) {
        if (hits >= keep) {
            counts[counts.length - 1] += combinations * BigInt(sides - 1) ** BigInt(count - hits);
        } else {
            const tail = keepHighest(count - hits, sides - 1, keep - hits, memo);
            for (const [index, ways] of tail.entries()) counts[hits * (sides - 1) + index] += combinations * ways;
        }
        combinations = combinations * BigInt(count - hits) / BigInt(hits + 1);
    }
    memo.set(key, counts);
    return counts;
}

function distribution(expression) {
    if (typeof expression !== 'string' || expression.length > 100) return null;
    const terms = expression.match(/[+-]?[^+-]+/g);
    if (!terms || terms.join('') !== expression) return null;
    let dice = 0;
    let min = 0;
    let counts = [1n];
    for (const term of terms) {
        if (/^[+-]?\d{1,6}$/.test(term)) {
            min += Number(term);
            continue;
        }
        const match = /^\+?(\d{0,2})d(\d{1,3})(?:kh(\d{1,2}))?$/i.exec(term);
        if (!match) return null;
        const count = Number(match[1] || 1);
        const sides = Number(match[2]);
        const keep = Number(match[3] ?? count);
        dice += count;
        if (!count || dice > 20 || !sides || sides > 100 || !keep || keep > count) return null;
        min += keep;
        if (keep === count) {
            for (let i = 0; i < count; i++) counts = addDie(counts, sides);
        } else {
            if (count > 10 || sides > 20) return null;
            const group = keepHighest(count, sides, keep);
            const result = Array.from({ length: counts.length + group.length - 1 }, () => 0n);
            for (const [i, left] of counts.entries()) {
                for (const [j, right] of group.entries()) result[i + j] += left * right;
            }
            counts = result;
        }
    }
    if (!dice) return null;
    const total = counts.reduce((a, b) => a + b, 0n);
    const sum = counts.reduce((a, b, i) => a + b * BigInt(min + i), 0n);
    return { min, max: min + counts.length - 1, mean: Number(sum) / Number(total), counts, total };
}

function percent(ways, total) {
    const rounded = Number((ways * 10_000n + total / 2n) / total);
    if (ways > 0n && rounded === 0) return '<0.01%';
    if (ways < total && rounded === 10_000) return '>99.99%';
    return (rounded / 100).toFixed(2) + '%';
}

module.exports = { distribution, percent };
