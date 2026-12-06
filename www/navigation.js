'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Render once per startup. Partial deployments serve the same menu to every client,
// including browsers without JavaScript and pages that load the header as a fragment.
function navigationPage(view, disabled, fragment = false) {
    const file = path.join(process.cwd(), 'views', view);
    if (disabled.size === 0) return (req, res) => res.sendFile(file);
    const html = fs.readFileSync(file, 'utf8');
    const $ = require('cheerio').load(html, {}, !fragment);
    for (const node of $('[data-www-feature]').toArray()) {
        const link = $(node);
        if (!disabled.has(link.attr('data-www-feature'))) continue;
        if (link.hasClass('navbar-brand')) link.removeAttr('href');
        else link.remove();
    }
    for (const node of $('.dropdown-menu').toArray()) {
        const menu = $(node);
        if (menu.find('a, button').length === 0) menu.closest('.dropdown').remove();
    }
    const rendered = $.html();
    return (req, res) => res.type('html').send(rendered);
}

module.exports = { navigationPage };
