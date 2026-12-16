/**
 * Shared slug and extensionless Pretty URL helpers for cincinnati.soccer.
 */

// Trim leading/trailing hyphens with linear pointer loops rather than regex to avoid ReDoS.
function collapseToKebab(value) {
    const dashed = String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    let start = 0;
    let end = dashed.length;
    while (start < end && dashed[start] === '-') start++;
    while (end > start && dashed[end - 1] === '-') end--;
    return dashed.slice(start, end);
}

function makeSlug(name, prefix = '') {
    if (!name) return prefix ? `${prefix}unknown` : 'unknown';
    const collapsed = collapseToKebab(name);
    return prefix + (collapsed || 'unknown');
}

/**
 * Reproduces pre-Pretty-URL 1-for-1 hyphen slugs (including `--` / trailing `-`) solely to emit
 * legacy 301 rules in `dist/_redirects`.
 */
function makeLegacySlug(name, prefix = '') {
    if (!name) return prefix ? `${prefix}unknown` : 'unknown';
    return prefix + String(name).toLowerCase().replace(/[^a-z0-9]/g, '-');
}

// Shared utility helpers: disk filename (`foo.html`) vs. extensionless Pretty URL href (`/foo`).
function makeHtmlFilename(name, prefix = '') {
    return `${makeSlug(name, prefix)}.html`;
}

function makePagePath(name, prefix = '') {
    return `/${makeSlug(name, prefix)}`;
}

function makeAgeSlug(groupName) {
    if (!groupName || typeof groupName !== 'string') return '';
    const parts = groupName.trim().split(/\s+/);
    if (parts.length < 2) return '';
    const genderSlug = collapseToKebab(parts[0]);
    if (genderSlug !== 'boys' && genderSlug !== 'girls') return '';
    const ageSlug = makeSlug(parts.slice(1).join(' '));
    if (!ageSlug || ageSlug === 'unknown') return '';
    return `${genderSlug}-${ageSlug}`;
}

function makeAgePath(groupName) {
    const slug = makeAgeSlug(groupName);
    return slug ? `/${slug}` : null;
}

// Strip leading `/` and `\` characters to neutralize protocol-relative redirects (`//evil.com`).
function stripHtmlExt(urlPath) {
    if (!urlPath) return '/';
    let s = String(urlPath).trim().replace(/^[/\\]+/, '');
    if (!s || s === 'index.html') return '/';
    if (s.endsWith('.html')) s = s.slice(0, -5);
    return `/${s}`;
}

module.exports = {
    makeSlug,
    makeLegacySlug,
    makeHtmlFilename,
    makePagePath,
    makeAgeSlug,
    makeAgePath,
    stripHtmlExt
};
