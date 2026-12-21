'use strict';
const i18n = require('../i18n/i18n.js');

const COMMANDS = Object.freeze({ roll: '1D100', check: 'cc 60', help: 'bothelp' });

async function quickStart({ groupid, userid, locale, channelType, join = false }) {
    await i18n.init();
    const code = locale ? i18n.normalizeLocale(locale) : await i18n.resolveLocale({ groupid, userid, channelType });
    const t = i18n.createTranslator(code);
    const copy = t('welcome.quick_start', { returnObjects: true });
    const title = join ? copy.join : copy.first;
    const language = groupid ? copy.lang_group : copy.lang_dm;
    const guide = i18n.getBothelpUrl(code);
    const support = 'https://support.hktrpg.com';
    const plain = [
        '🎲 ' + title,
        ...Object.entries(COMMANDS).map(([key, cmd]) => cmd + '  ' + copy[key]),
        language, copy.guide + '  ' + guide, copy.support + '  ' + support, copy.more
    ].join('\n');
    return { copy, title, language, locale: code, guide, support, plain };
}

module.exports = { quickStart, COMMANDS };
