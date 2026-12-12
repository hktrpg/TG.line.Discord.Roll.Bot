'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { load } = require('cheerio');
const { getExportTemplate } = require('../modules/roll-worker/export-template');

describe('Discord HTML export', () => {
    test('precompiles the bundled demo without requiring eval in exported logs', () => {
        const html = getExportTemplate();
        const $ = load(html);
        const policy = $('meta[http-equiv="Content-Security-Policy"]');
        expect(policy.attr('content')).toContain('script-src');
        expect(policy.attr('content')).not.toContain("'unsafe-eval'");
        expect(policy.prevAll('script')).toHaveLength(0);
        expect($('#app').html()).toBe('');
        expect(html).toContain('render: (() => {');
        expect(html).toContain('chat-search-keyword');
        expect(html).not.toMatch(/\beval\s*\(|new Function\s*\(|\/\* log-render \*\//);
        expect(html).not.toContain('window.aesData =');
        expect(getExportTemplate()).toBe(html);
    });

    test.each([
        ['demo', 'vue.global.prod.js'],
        ['export', 'vue.runtime.global.prod.js']
    ])('%s uses Vue matching the compiler with verified integrity', (mode, filename) => {
        const demo = path.join(__dirname, '../views/discordlog-new.html');
        const $ = load(mode === 'demo' ? fs.readFileSync(demo, 'utf8') : getExportTemplate());
        const version = require('@vue/compiler-dom/package.json').version;
        const script = $('#log-vue');
        expect(script.attr('src')).toBe('https://cdn.jsdelivr.net/npm/vue@' + version + '/dist/' + filename);
        const build = fs.readFileSync(require.resolve('vue/dist/' + filename));
        expect(script.attr('integrity')).toBe('sha384-' + createHash('sha384').update(build).digest('base64'));
    });
});
