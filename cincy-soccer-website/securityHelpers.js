/**
 * Security helpers for static HTML / JSON-LD / client search output.
 */

// Fail closed on non-HTTP(S) schemes (blocks `javascript:`, `data:`, protocol-relative URLs, etc.).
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

// Escape `<`, `>`, `&`, and Unicode line terminators so JSON-LD never breaks out of `<script>`.
function safeJsonLd(data) {
    return JSON.stringify(data, null, 2)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

// Allow safe root-relative or http(s) URLs; mirrored client-side as `isSafeUrl` in `assets/site.js` (keep in sync).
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

// Decode `&amp;` last so double-encoded strings (e.g., `&amp;lt;`) are never over-decoded.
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
