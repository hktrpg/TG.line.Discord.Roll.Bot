'use strict';

const fs = require('node:fs');
const path = require('node:path');
const i18n = require('../i18n/i18n.js');

const ignored = ['z_', 'rollbase', 'demo', 'export', 'forward', 'help', 'init', 'request-rolling', 'token', 'edit'];

function isWebRollFile(file) {
    return file.endsWith('.js') && !ignored.some(prefix => file.startsWith(prefix));
}

function isWebRoll(pack) {
    return pack?.webCommand !== false && Array.isArray(pack?.discordCommand) &&
        typeof pack.gameName === 'function' && typeof pack.getHelpMessage === 'function';
}

function registerRollSystems(www, { rejectIfApiRateLimited, resolveWwwLocale, directory = path.join(process.cwd(), 'roll') }) {
    // Resolve the parameter against local filenames only. Never load a path from the URL.
    function* packs(system) {
        for (const file of fs.readdirSync(directory)) {
            if (!isWebRollFile(file)) continue;
            const name = file.slice(0, -3);
            if (system !== undefined && name !== system) continue;
            try {
                const pack = require(path.join(directory, file));
                if (isWebRoll(pack) && pack.discordCommand.length > 0) yield { name, pack };
            } catch {
                console.warn('[Web Server] Failed to load roll system', name);
            }
        }
    }

    www.get('/roll/systems', async (req, res) => {
        if (await rejectIfApiRateLimited(req, res)) return;
        await i18n.init();
        const locale = resolveWwwLocale(req);
        const params = { locale, t: i18n.createTranslator(locale) };
        const systems = [];
        for (const { name, pack } of packs()) {
            try {
                const game = await pack.gameName(params);
                const displayName = /【([^】]+)】/.exec(game)?.[1] || game || name;
                const helpMessage = await pack.getHelpMessage(params);
                systems.push({ name, displayName, helpMessage: helpMessage ?? null });
            } catch {
                console.warn('[Web Server] Failed to describe roll system', name);
            }
        }
        res.json({ systems });
    });

    www.get('/roll/:system/commands', async (req, res) => {
        if (await rejectIfApiRateLimited(req, res)) return;
        await i18n.init();
        const system = req.params.system;
        for (const { pack } of packs(system)) {
            // Only publish slash command metadata. Discovery never runs a command.
            const commands = pack.discordCommand.map(({ data }) => ({
                data: i18n.enrichSlashCommandLocalizations(data.toJSON())
            }));
            return res.json({ system, commands });
        }
        res.status(404).json({ error: 'system_not_found_or_no_discordCommand' });
    });
}

module.exports = { registerRollSystems, isWebRollFile, isWebRoll };
