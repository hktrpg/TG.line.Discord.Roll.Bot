'use strict';

const isHttpUrl = (value) => /^https?:\/\//i.test(String(value || '').trim());

function getExportHtmlRedirectHosts() {
    const hosts = new Set();
    // Preferred: explicit host list for portability across deployments.
    const configuredHosts = String(process.env.EXPORT_HTML_REDIRECT_HOSTS || '')
        .split(',')
        .map(host => host.trim().toLowerCase())
        .filter(Boolean);
    for (const host of configuredHosts) {
        hosts.add(host);
    }

    // Fallback: infer from WEB_LINK (e.g. https://log.example.com/).
    if (hosts.size === 0 && process.env.WEB_LINK) {
        try {
            const url = new URL(process.env.WEB_LINK);
            if (url.hostname) {
                hosts.add(url.hostname.toLowerCase());
            }
        } catch (error) {
            console.warn('[Web Server] Invalid WEB_LINK for export redirect host inference:', error.message);
        }
    }
    // Also infer from LOGLINK when it is configured as a URL.
    if (process.env.LOGLINK && isHttpUrl(process.env.LOGLINK)) {
        try {
            const url = new URL(process.env.LOGLINK);
            if (url.hostname) {
                hosts.add(url.hostname.toLowerCase());
            }
        } catch (error) {
            console.warn('[Web Server] Invalid LOGLINK for export redirect host inference:', error.message);
        }
    }
    return hosts;
}

module.exports = { getExportHtmlRedirectHosts, isHttpUrl };
