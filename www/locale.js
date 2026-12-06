'use strict';

const i18n = require('../modules/i18n/i18n');

function resolveWwwLocale(req) {
    const fromQuery = req?.query?.lang;
    const fromHeader = req?.headers?.['accept-language']?.split(',')[0];
    return i18n.normalizeLocale(fromQuery || fromHeader);
}

function getWwwT(req) {
    return i18n.createTranslator(resolveWwwLocale(req));
}

function getSocketT(socket) {
    return i18n.createTranslator(socket?._hktrpgLocale || i18n.DEFAULT_LOCALE);
}

function flattenI18nSection(section, prefix, output) {
    if (!section || typeof section !== 'object') {
        return;
    }
    for (const [key, value] of Object.entries(section)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            flattenI18nSection(value, path, output);
        } else {
            output[path] = value;
        }
    }
}

function buildWwwI18nBundle(locale) {
    const normalized = i18n.normalizeLocale(locale);
    const t = i18n.createTranslator(normalized);
    const tDefault = i18n.createTranslator(i18n.DEFAULT_LOCALE);
    const strings = {};
    const fallback = {};
    flattenI18nSection(t('www.views', { returnObjects: true }), 'www.views', strings);
    flattenI18nSection(t('www.busstop', { returnObjects: true }), 'www.busstop', strings);
    const character = t('character', { returnObjects: true });
    if (character && typeof character === 'object') {
        for (const [key, value] of Object.entries(character)) {
            if (key.startsWith('validation_') && typeof value === 'string') {
                strings[`character.${key}`] = value;
            }
        }
    }
    flattenI18nSection(tDefault('www.views', { returnObjects: true }), 'www.views', fallback);
    flattenI18nSection(tDefault('www.busstop', { returnObjects: true }), 'www.busstop', fallback);
    const characterDefault = tDefault('character', { returnObjects: true });
    if (characterDefault && typeof characterDefault === 'object') {
        for (const [key, value] of Object.entries(characterDefault)) {
            if (key.startsWith('validation_') && typeof value === 'string') {
                fallback[`character.${key}`] = value;
            }
        }
    }
    return { locale: normalized, strings, fallback };
}

module.exports = { i18n, resolveWwwLocale, getWwwT, getSocketT, buildWwwI18nBundle };
