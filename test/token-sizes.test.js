'use strict';

const sharp = require('sharp');
const { getName, colorTextBuilder, discordCommand, rollDiceCommand } = require('../roll/token');

test.each(['.token', '.token2', '.token3'])('parses both caption sizes for %s', async command => {
    const result = await getName({}, command + ' --size 52,32\r\n林夕\r\n法師');
    expect(result).toEqual({ text: '林夕', secondLine: '法師', fontSizes: [52, 32] });
    const single = await getName({}, command + ' --size 40 Ella');
    expect(single).toMatchObject({ text: 'Ella', fontSizes: [40, 40] });
});

test('slash options are numeric, bounded and apply to the correct lines', async () => {
    for (const { data } of discordCommand.slice(0, 3)) {
        const options = data.toJSON().options.filter(option => option.name.startsWith('size'));
        expect(options.map(option => option.name)).toEqual(['size', 'size2']);
        for (const option of options) expect(option).toMatchObject({ type: 4, min_value: 12, max_value: 96 });
    }
    const result = await getName({ interaction: true, fontSizes: [34, 28] }, '.token\n--size 81\ntext');
    expect(result).toMatchObject({ text: '--size 81', secondLine: 'text', fontSizes: [34, 28] });
});

test.each(['11', '97', '40,100', 'abc', '23,33,44', '1e2', '-1', '23px', ''])('rejects invalid size %s before image handling', async value => {
    const result = await rollDiceCommand({
        inputStr: '.token --size ' + value, mainMsg: ['.token', '--size', value], botname: 'Discord',
        discordMessage: {}, t: key => key
    });
    expect(result.text).toBe('token.invalid_size');
});

test('defaults are unchanged and caption markup is rendered as text by sharp', async () => {
    const args = { size: [92, 61], position: 96, text: 'A & B <C>' };
    expect(colorTextBuilder(args).toString()).toContain('font-size: 92px');
    expect(colorTextBuilder({ ...args, text2: 'Y' }).toString()).toContain('font-size: 61px');
    const svg = colorTextBuilder({ ...args, text2: '</text>', fontSizes: [40, 25] });
    expect(svg.toString()).toContain('font-size: 40px');
    expect(svg.toString()).toContain('font-size: 25px');
    expect(svg.toString()).toContain('A &amp; B &lt;C&gt;');
    expect(svg.toString()).toContain('&lt;/text&gt;');
    const info = await sharp(svg).png().toBuffer({ resolveWithObject: true });
    expect(info.info).toMatchObject({ width: 520, height: 520, format: 'png' });
});

test('different font sizes change the actual rendered label height', async () => {
    const measure = async size => {
        const svg = colorTextBuilder({ size: [92, 61], position: 96, text: 'M', fontSizes: [size] });
        const { info } = await sharp(svg).trim().png().toBuffer({ resolveWithObject: true });
        return info.height;
    };
    expect(await measure(60)).toBeGreaterThan(await measure(24));
});
