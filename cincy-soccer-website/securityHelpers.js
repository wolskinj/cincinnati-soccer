/**
 * Security helpers for static HTML / JSON-LD / client search output.
 */

function sanitizeExternalUrl(url) {
    if (typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return parsed.href;
        }
        return '';
    } catch {
        return '';
    }
}

function safeJsonLd(data) {
    return JSON.stringify(data, null, 2)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function isSafeSearchUrl(url) {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed || /^(\/\/|\/\\)/.test(trimmed) || trimmed.includes('\\')) {
        return false;
    }
    try {
        if (trimmed.startsWith('/')) {
            const parsed = new URL(trimmed, 'https://cincinnati.soccer');
            return parsed.origin === 'https://cincinnati.soccer';
        }
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function decodeBasicEntities(str) {
    return String(str || '')
        .replace(/&#39;|&#x27;/gi, "'")
        .replace(/&quot;|&#34;/gi, '"')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&');
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

module.exports = {
    sanitizeExternalUrl,
    safeJsonLd,
    isSafeSearchUrl,
    decodeBasicEntities,
    escapeHtml
};
