'use strict';

const fs = require('node:fs');
const path = require('node:path');

let cachedTemplate;

// Only the checked-in demo is compiled. Never pass chat content, keys, or
// channel names into the compiler or put them in the shared template cache.
function getExportTemplate() {
    if (cachedTemplate) return cachedTemplate;
    const { compile } = require('@vue/compiler-dom');
    const { load } = require('cheerio');
    const source = fs.readFileSync(path.join(__dirname, '../../views/discordlog-new.html'), 'utf8');
    const $ = load(source);
    const app = $('#app');
    const vue = $('#log-vue');
    const marker = '/* log-render */';
    if (app.length !== 1 || !app.html()?.trim() || vue.length !== 1 || source.split(marker).length !== 2) {
        throw new Error('Invalid Discord log template');
    }

    const { code } = compile(app.html(), {
        mode: 'function', prefixIdentifiers: true, hoistStatic: true, comments: false
    });
    app.empty();
    // Use the runtime matching the server compiler. The raw demo keeps the
    // full build so it can still be opened directly by a developer.
    vue.attr('src', 'https://cdn.jsdelivr.net/npm/vue@3.5.47/dist/vue.runtime.global.prod.js');
    vue.attr('integrity', 'sha384-ovV6RFS9oCrYRW0aa6yOgVBfjlW/7apiGM0xLK+Qn1NkQxS9YGaFasgmco5ULpgY');
    $('meta[charset]').after(
        '<meta http-equiv="Content-Security-Policy" content="script-src \'self\' \'unsafe-inline\' '
        + 'https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://d3js.org '
        + 'https://code.jquery.com https://stackpath.bootstrapcdn.com">'
    );
    cachedTemplate = $.html().replace(marker, () => 'render: (() => {\n' + code + '\n})(),');
    return cachedTemplate;
}

module.exports = { getExportTemplate };
