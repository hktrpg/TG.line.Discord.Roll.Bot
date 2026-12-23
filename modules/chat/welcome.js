'use strict';
const i18n = require('../i18n/i18n.js');

const COMMANDS = Object.freeze({ roll: '1D100', multi: '.5 cc 80', help: 'bothelp' });

// The original messages are the single source of copy for all platforms.
// Only strip box drawing. An unrecognized layout falls back to the full text.
function readSections(lines) {
    const sections = [];
    const greeting = [];
    for (const line of lines) {
        const heading = /^[╭├]─+\s*(.*?)\s*─+$/.exec(line.trim());
        if (heading) {
            sections.push({ title: heading[1], lines: [] });
            continue;
        }
        const value = line.replace(/^│/, '').trim();
        if (!value || /^╰─+$/.test(value)) continue;
        (sections.at(-1)?.lines ?? greeting).push(value);
    }
    if (greeting.length === 0 || sections.length !== 6) return;
    const [intro, features, commands, links, notes, language] = sections;
    if (commands.lines.length !== 3 || !Object.values(COMMANDS).every((cmd, i) => commands.lines[i].endsWith(cmd))) return;
    return { greeting, intro, features, commands, links, notes, language };
}

// Report, guide, wiki, portfolio and community URLs follow their label in the source.
function renderLines(section, formatLink, formatLine = line => line) {
    const result = [];
    for (let index = 0; index < section.lines.length; index++) {
        const line = section.lines[index];
        const next = section.lines[index + 1];
        if (next && /^https?:\/\/\S+$/i.test(next)) {
            result.push(formatLink(line.replace(/[:：]$/, ''), next));
            index++;
        } else result.push(formatLine(line));
    }
    return result.join('\n');
}

async function quickStart({ groupid, userid, locale, channelType, join = false }) {
    await i18n.init();
    const code = locale ? i18n.normalizeLocale(locale) : await i18n.resolveLocale({ groupid, userid, channelType });
    const t = i18n.createTranslator(code);
    const copy = t('welcome.quick_start', { returnObjects: true });
    // Join before fallback resolution so English blank lines do not inherit a second greeting.
    const body = t(join ? 'welcome.join_message' : 'welcome.first_time_message', { joinArrays: '\n' });
    const language = t('welcome.i18n_guide', { joinArrays: '\n' });
    const plain = body + '\n' + language;
    return { copy, locale: code, join, plain, sections: readSections(plain.split('\n')) };
}

module.exports = { quickStart, COMMANDS, renderLines };
