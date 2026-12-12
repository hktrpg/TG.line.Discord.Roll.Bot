'use strict';

// Translate the text format from the original StoryTeller prototype into RUN_DESIGN.
// Keep the current author requirement and let the existing importer enforce its limits.
const identifier = /^[a-z][a-z0-9_]{0,63}$/i;
const number = /^-?\d{1,9}$/;
const operation = /^([a-z][a-z0-9_]{0,63})([+*/-])(\d{1,9})$/i;

function keyFor(input) {
    const key = input.toLowerCase();
    if (!identifier.test(key) || Object.hasOwn(Object.prototype, key) || key === 'prototype') return '';
    return key === 'name' ? 'cat_name' : key;
}

function readCalculation(token) {
    const match = operation.exec(token);
    if (!match || !keyFor(match[1]) || (match[2] === '/' && Number(match[3]) === 0)) return null;
    return { key: keyFor(match[1]), op: match[2], amount: Number(match[3]) };
}

function parseCalculations(input) {
    if (typeof input !== 'string') return null;
    const steps = input.split(',').map(readCalculation);
    return steps.every(Boolean) ? steps : null;
}

function applyCalculations(input, variables) {
    const steps = parseCalculations(input);
    if (!steps) return;
    for (const { key, op, amount } of steps) {
        const old = Number(variables[key] ?? 0);
        let next;
        switch (op) {
            case '+': next = old + amount; break;
            case '-': next = old - amount; break;
            case '*': next = old * amount; break;
            case '/': next = old / amount; break;
        }
        if (Number.isFinite(next)) variables[key] = next;
    }
}

function convertLegacyStory(source) {
    if (!/^[\t ]*#setting\s*$/im.test(source)) return { source };
    const input = source.split(/\r?\n/).map(line => line.trim());
    const pages = new Set();
    const links = [];
    const values = new Map();
    const prompts = new Set();
    const output = [];
    const seen = new Map();
    let page, lineNumber, endText = false;
    const fail = () => ({ line: lineNumber });
    const idFor = id => id === '1' ? '0' : id === 'end' ? '1' : id;
    const variable = raw => {
        const key = keyFor(raw);
        if (!key) throw new SyntaxError('Invalid story variable');
        if (!values.has(key)) values.set(key, 0);
        return key;
    };
    function expand(text) {
        const result = text.replaceAll(/\{(show|ask):\s*(\w+)\s*\}/gi, (_, action, name) => {
            const key = variable(name);
            if (action.toLowerCase() === 'show') return '{' + key + '}';
            prompts.add(key);
            return '';
        });
        if (/\{(?:show|ask|cal|goto|if|image|time|max)\b/i.test(result)) throw new SyntaxError('Unsupported story directive');
        return result.trim();
    }

    try {
        for (const [index, line] of input.entries()) {
            lineNumber = index + 1;
            if (!line || line.startsWith('//') || /^={3,}$/.test(line)) continue;
            if (/^\[meta\]\s*(author|title)\s+"[^"]+"$/i.test(line)) {
                output.push(line);
                continue;
            }
            let m = /^#(setting|[1-9]\d{0,8}|end)$/i.exec(line);
            if (m) {
                page = m[1].toLowerCase();
                if (pages.has(page) || (pages.size === 0 && page !== 'setting')) return fail();
                pages.add(page);
                seen.clear();
                if (page !== 'setting') output.push('[label] ' + idFor(page));
                if (page === 'end') output.push('[ending]');
                continue;
            }
            if (!page) return fail();
            if (page === 'setting') {
                m = /^\{cal:\s*(\w+)\s+(\S+)\s*\}$/i.exec(line);
                if (!m || (!number.test(m[2]) && !/^none$/i.test(m[2]))) return fail();
                values.set(variable(m[1]), Number(m[2]) || 0);
                continue;
            }
            m = /^\{title(?::([^{}]*))?\}\s*(.*)$/i.exec(line);
            if (m) {
                const title = (m[1] || m[2]).trim();
                if (title) output.push('[title] ' + title);
                continue;
            }
            m = /^\{(content|image:)\}\s*(.*)$/i.exec(line);
            if (m) {
                const text = expand(m[2]);
                if (page === 'end' && text) endText = true;
                output.push('[text] ' + text);
                continue;
            }
            m = /^\{choice\d*\}\s*([^{}|]+?)\s*(?:\{if:\s*([^{}]+)\})?\s*\{goto:\s*#([1-9]\d{0,8}|end)\s*\}(.*)$/i.exec(line);
            if (!m || page === 'end' || !m[1].trim()) return fail();
            const target = m[3].toLowerCase();
            links.push({ target, line: lineNumber });
            const n = seen.get(target) || 0;
            if (n > 26) return fail();
            seen.set(target, n + 1);
            // Suffixes distinguish choices with different effects but the same destination.
            const action = idFor(target) + (n ? String.fromCodePoint(96 + n) : '');
            const fields = ['-> ' + m[1].trim(), action];
            if (m[2]) {
                const condition = /^(\w+)\s*(==|!=|>=|<=|>|<)\s*(-?\d{1,9})$/.exec(m[2].trim());
                if (!condition) return fail();
                fields.push('ifs=' + variable(condition[1]) + condition[2] + condition[3]);
            }
            const changes = [];
            const tail = m[4].replaceAll(/\{cal:\s*(\w+)\s+([+*/-])\s*(\d{1,9})\s*\}/gi, (_, name, op, amount) => {
                changes.push(variable(name) + op + amount);
                return '';
            });
            if (tail.trim()) return fail();
            if (changes.length > 0) {
                const cal = changes.join(',');
                if (!parseCalculations(cal)) return fail();
                fields.push('cal=' + cal);
            }
            output.push(fields.join(' | '));
        }
    } catch (error) {
        if (error instanceof SyntaxError) return fail();
        throw error;
    }
    for (const link of links) {
        if (!pages.has(link.target)) return { line: link.line };
    }
    if (!pages.has('1') || !endText || page !== 'end') return fail();
    const definitions = [];
    for (const [key, value] of values) {
        if (prompts.has(key)) definitions.push('[player_var] ' + key + ' "' + key + '"');
        else definitions.push('[var_def] ' + key + ' ' + value + ' ' + value);
    }
    return { source: [...definitions, ...output, '[choice]', '-> END | END'].join('\n') };
}

module.exports = { convertLegacyStory, parseCalculations, applyCalculations };
