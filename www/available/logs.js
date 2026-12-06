'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkRateLimit, rejectIfApiRateLimited } = require('../limits');

const { getExportHtmlRedirectHosts, isHttpUrl } = require('../public-hosts');

function mount(www) {
    // Base directory for exported HTML logs, shared with other services.
    // LOGLINK may be configured as a public URL; local file serving must always use a filesystem path.
    const exportBaseDir = (!process.env.LOGLINK || isHttpUrl(process.env.LOGLINK))
        ? path.join(process.cwd(), 'export')
        : path.resolve(process.env.LOGLINK, 'export');

    www.get('/log/:id', async (req, res) => {
        if (await rejectIfApiRateLimited(req, res)) return;
        if (req.originalUrl.endsWith('html')) {
            // Sanitize and validate the file path (reject sibling-dir prefix escapes).
            // Use CodeQL-recognized RelativePathStartsWithSanitizer shape:
            // relative.startsWith(".." + path.sep) || relative === ".."
            const baseDir = path.resolve(exportBaseDir);
            const logPath = path.resolve(baseDir, req.params.id);
            const relative = path.relative(baseDir, logPath);
            if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
                res.sendFile(process.cwd() + '/views/includes/error.html');
                return;
            }

            if (!fs.existsSync(logPath)) {
                res.sendFile(process.cwd() + '/views/includes/error.html');
                return;
            }

            // Send the validated file path
            res.sendFile(logPath);
        } else {
            // Send error.html for non-html requests
            res.sendFile(process.cwd() + '/views/includes/error.html');
        }
    });
}

function mountLegacy(www, enabled) {
    const exportHtmlRedirectHosts = getExportHtmlRedirectHosts();
    // Backward-compatible shortcut:
    // /<file>.html -> /log/<file>.html
    // This keeps old/shared links working while preserving /log path validation.
    www.get(/^\/([^/]+\.html)$/i, async (req, res, next) => {
        if (await checkRateLimit('api', req.ip)) {
            res.status(429).end();
            return;
        }
        // Restrict shortcut redirect to configured export-link hosts only.
        // Use EXPORT_HTML_REDIRECT_HOSTS for multi-domain deployments.
        const requestHost = String(req.hostname || '').toLowerCase();
        if (!exportHtmlRedirectHosts.has(requestHost)) {
            next();
            return;
        }
        if (!enabled) return res.sendStatus(404);
        const fileName = req.params[0];
        res.redirect(`/log/${encodeURIComponent(fileName)}`);
    });
}

module.exports = {
    mount,
    mountLegacy
};
