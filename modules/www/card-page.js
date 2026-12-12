'use strict';

const fs = require('node:fs');
const path = require('node:path');
const helmet = require('helmet');
const config = require('../config/csp');

const views = path.resolve(__dirname, '../../views');
const withoutEval = sources => sources.filter(source => source !== "'unsafe-eval'");
// Only the card pages use precompiled templates. Legacy pages keep their existing policy.
const cardPolicy = helmet.contentSecurityPolicy({
    directives: {
        ...config,
        scriptSrc: withoutEval(config.scriptSrc),
        scriptSrcElem: withoutEval(config.scriptSrcElem)
    }
});

function sendCardPage(req, res, next, isPublic) {
    return cardPolicy(req, res, error => {
        if (error) return next(error);
        res.sendFile(path.join(views, isPublic ? 'characterCardPublic.html' : 'characterCard.html'));
    });
}

let cachedScript;
function getCardScript() {
    if (cachedScript) return cachedScript;

    // Compile only the two repository templates. Neither requests nor card data
    // enter the compiler. Browser-side interpolation happens in the Vue runtime.
    const { compile } = require('@vue/compiler-dom');
    const { load } = require('cheerio');
    const read = file => fs.readFileSync(path.join(views, 'common', file), 'utf8');
    const card = load(read('hybridCharacterCardUI.html'), null, false);
    card('script, style').remove();
    const list = load(read('characterCardModals.html'))('#array-cardList');
    if (list.length !== 1 || card('.character-header').length === 0) {
        throw new Error('Missing character card template');
    }
    const render = template => {
        const { code } = compile(template, {
            mode: 'function', prefixIdentifiers: true, hoistStatic: true, comments: false
        });
        return '(() => {\n' + code + '\n})()';
    };
    const runtime = fs.readFileSync(require.resolve('vue/dist/vue.runtime.global.prod.js'), 'utf8');
    cachedScript = runtime + '\n;window.cardViews = {\ncard: ' + render(card.html())
        + ',\nlist: ' + render(list.html()) + '\n};\n';
    return cachedScript;
}

function sendCardScript(req, res) {
    res.type('application/javascript').send(getCardScript());
}

module.exports = { sendCardPage, sendCardScript };
