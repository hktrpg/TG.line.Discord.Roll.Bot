'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { load } = require('cheerio');

const source = fs.readFileSync(path.join(__dirname, '../views/theater.html'), 'utf8');
const $ = load(source);

test('theater loads the Pixi CSP adapter before starting the application', () => {
    const meta = $('meta[http-equiv="Content-Security-Policy"]');
    expect(meta.attr('content')).toContain('script-src');
    expect(meta.attr('content')).not.toContain("'unsafe-eval'");
    expect(meta.prevAll('script')).toHaveLength(0);
    expect(source).not.toMatch(/\beval\s*\(|Vue\.createApp/);
    const shim = $('script[src*="@pixi/unsafe-eval"]');
    expect(shim.attr('integrity')).toMatch(/^sha384-/);
    expect(shim.prevAll('script[src*="pixi.min.js"]')).toHaveLength(1);
    expect(source.indexOf(shim.attr('src'))).toBeLessThan(source.indexOf('new PIXI.Application'));
});

test('layer options follow stage order and only listed filters reach selected layers', () => {
    const children = [{ appType: 'text', zIndex: 300 }, { appType: 'background', zIndex: -100 }];
    const stage = { children, sortChildren: () => children.sort((a, b) => a.zIndex - b.zIndex) };
    const select = {
        selectedOptions: [{ index: 1 }],
        replaceChildren(...options) { this.options = options; }
    };
    const names = $('.form-check-input[value]').toArray().map(el => $(el).attr('value')).filter(Boolean);
    expect(names).toHaveLength(9);
    class Filter {}
    const context = {
        app: { stage },
        document: {
            getElementById: () => select,
            querySelectorAll: () => [...names, 'constructor', 'unknown'].map(value => ({ value }))
        },
        Option: class {
            constructor(text, value) {
                this.text = text;
                this.value = value;
            }
        },
        $: () => ({ trigger() {} }),
        PIXI: { filters: Object.fromEntries(names.map(name => [name === 'blurFilter' ? 'BlurFilter' : name, Filter])) }
    };
    const actions = source.slice(source.indexOf('function filterON()'), source.indexOf('function createDialogBox('));
    const begin = source.indexOf('function refreshLayerList()');
    const setup = source.slice(begin, source.indexOf('</script>', begin));
    vm.runInNewContext(setup + actions + '\nrefreshLayerList(); filterON();', context,
        { contextCodeGeneration: { strings: false, wasm: false } });
    expect(select.options.map(option => option.text)).toEqual(['0 background', '1 text']);
    expect(children[0].filters).toBeUndefined();
    expect(children[1].filters).toHaveLength(names.length);
    expect(children[1].filters.every(item => item instanceof Filter)).toBe(true);
    context.clearFilter();
    expect(children[1].filters).toHaveLength(0);
});
