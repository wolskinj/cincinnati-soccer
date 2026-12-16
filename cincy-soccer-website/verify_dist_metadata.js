/**
 * Post-build recursive HTML and Cloudflare `_headers` verification suite.
 * Enforces Open Graph, Twitter, favicon/manifest, Pretty URLs, AdSense zero-CLS & slot-count limits,
 * ad-free strict CSP blocks (`! Content-Security-Policy`), JSON-LD syntax, and title length caps (`<= 60`).
 * Note: Self-executes on `require('./verify_dist_metadata.js')` at the end of `build.js`.
 */
const fs = require('fs');
const path = require('path');
const CONFIG = require('../data/config');
const { decodeBasicEntities } = require('./securityHelpers');

const DIST_DIR = path.join(__dirname, 'dist');
const ADSENSE_CLIENT = (CONFIG.adsense && CONFIG.adsense.client) ? CONFIG.adsense.client : 'ca-pub-7915021068737339';
const NO_ADS_PAGES = new Set(['404.html', 'privacy-policy.html', 'cookie-policy.html']);
const STATIC_LEGAL_PAGES = new Set(['privacy-policy.html', 'cookie-policy.html']);

function checkFileMetadata(filePath) {
    const html = fs.readFileSync(filePath, 'utf8');
    const relPath = path.relative(DIST_DIR, filePath).replace(/\\/g, '/');
    const issues = [];

    // Check Open Graph
    if (!html.includes('<meta property="og:site_name"')) issues.push('Missing og:site_name');
    if (!html.includes('<meta property="og:title"')) issues.push('Missing og:title');
    if (!html.includes('<meta property="og:description"')) issues.push('Missing og:description');
    if (!html.includes('<meta property="og:image"')) issues.push('Missing og:image');
    if (!html.includes('<meta property="og:url"')) issues.push('Missing og:url');

    // Check Twitter Card
    if (!html.includes('<meta name="twitter:card"')) issues.push('Missing twitter:card');
    if (!html.includes('<meta name="twitter:title"')) issues.push('Missing twitter:title');
    if (!html.includes('<meta name="twitter:description"')) issues.push('Missing twitter:description');
    if (!html.includes('<meta name="twitter:image"')) issues.push('Missing twitter:image');

    // Check Favicons & Manifest
    if (!html.includes('<link rel="icon" type="image/x-icon" href="/favicon.ico">')) issues.push('Missing /favicon.ico link');
    if (!html.includes('<link rel="icon" type="image/png"')) issues.push('Missing PNG favicon link');
    if (!html.includes('<link rel="apple-touch-icon"')) issues.push('Missing apple-touch-icon link');
    if (!html.includes('<link rel="manifest"')) issues.push('Missing site.webmanifest link');

    // Check Data Discovery Link
    if (!html.includes('<link rel="alternate" type="application/json"')) issues.push('Missing search-index.json discovery link');

    // Check Canonical URL & Pretty URL enforcement
    const canonicalMatch = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i);
    if (!canonicalMatch) {
        issues.push('Missing canonical link');
    } else if (/\.html$/i.test(canonicalMatch[1])) {
        issues.push(`Canonical URL should use extensionless Pretty URL: ${canonicalMatch[1]}`);
    }

    const ogUrlMatch = html.match(/<meta\s+property="og:url"\s+content="([^"]+)"/i);
    if (ogUrlMatch && /\.html$/i.test(ogUrlMatch[1])) {
        issues.push(`og:url should use extensionless Pretty URL: ${ogUrlMatch[1]}`);
    }

    // Check internal anchor links do not retain .html suffixes or javascript: URLs
    const anchorMatches = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)];
    for (const match of anchorMatches) {
        const href = (match[1] || match[2] || '').trim();
        if (!href) continue;
        if (/^javascript:/i.test(href)) {
            issues.push(`Disallowed javascript: href found: ${href}`);
            break;
        }
        if (/^(https?:|mailto:|tel:|#)/i.test(href)) continue;
        if (/\.html(?:$|[?#])/i.test(href)) {
            issues.push(`Internal anchor href uses legacy .html suffix: ${href}`);
            break;
        }
    }

    // Check Google AdSense policy & CSP external asset bans
    const isNoAdsPage = NO_ADS_PAGES.has(relPath) || (relPath.startsWith('tournament-') && html.includes('empty-state-card'));
    if (isNoAdsPage) {
        if (html.includes('adsbygoogle.js') || html.includes(ADSENSE_CLIENT) || html.includes('<ins class="adsbygoogle"')) {
            issues.push('Ad-free page must not include Google AdSense scripts or slots');
        }
    } else {
        if (!html.includes(ADSENSE_CLIENT)) {
            issues.push('Missing Google AdSense client script');
        }
        if (!html.includes('data-overlays="bottom"')) {
            issues.push('AdSense script missing data-overlays="bottom"');
        }
        if (html.includes('rel="preconnect" href="https://pagead2.googlesyndication.com"')) {
            issues.push('Disallowed AdSense preconnect hint hurting cellular LCP');
        }
        if (/adsbygoogle\.push\s*\(/i.test(html)) {
            issues.push('Inline adsbygoogle.push() script found in HTML (use /assets/site.js)');
        }
        if (/\bdata-ad-format=/i.test(html) || /\bdata-full-width-responsive=/i.test(html)) {
            issues.push('Ad slot must omit data-ad-format and data-full-width-responsive');
        }
        const insMatches = html.match(/<ins\s+class="adsbygoogle\b/gi) || [];
        if (insMatches.length < 1 || insMatches.length > 2) {
            issues.push(`Expected 1-2 manual AdSense slots, found ${insMatches.length}`);
        }
    }

    if (html.includes('fonts.googleapis.com')) {
        issues.push('Disallowed external Google Fonts stylesheet (blocked by CSP)');
    }
    if (html.includes('mirrors.creativecommons.org')) {
        issues.push('Disallowed external Creative Commons icon URL (use /assets/*.svg)');
    }

    // Externalized Assets, Strict CSP Hygiene & Legal Cleanliness
    if (/&amp;(?:#39;|#x27;|amp;|quot;)/i.test(html)) {
        issues.push('Double-escaped HTML entity found');
    }
    if (html.includes('FAQPage')) {
        issues.push('FAQPage schema must be omitted');
    }
    if (/\bonkeyup=/i.test(html)) {
        issues.push('Inline onkeyup handler must be removed (externalized to /assets/site.js)');
    }
    if (html.includes('__________')) {
        issues.push('Unreplaced blank legal placeholder found (__________)');
    }
    if (!STATIC_LEGAL_PAGES.has(relPath)) {
        if (!html.includes('/assets/site.css')) {
            issues.push('Missing external stylesheet /assets/site.css');
        }
        if (!html.includes('/assets/site.js')) {
            issues.push('Missing external script /assets/site.js');
        }
        if (/<style\b/i.test(html)) {
            issues.push('Inline <style> block found in template-generated HTML');
        }
    }

    // Check Title Length (Bing Webmaster Rule 50: Max 60 chars)
    const titleMatch = html.match(/<title>(.*?)<\/title>/i);
    if (!titleMatch) {
        issues.push('Missing <title> tag');
    } else {
        const renderedTitle = decodeBasicEntities(titleMatch[1]);
        if (renderedTitle.length > 60) {
            issues.push(`Title tag too long (${renderedTitle.length} chars > 60)`);
        }
    }

    // Check Data Freshness Signals for AI Search Engines
    if (!html.includes('article:modified_time')) issues.push('Missing article:modified_time freshness tag');
    if (!html.includes('dateModified')) issues.push('Missing dateModified in JSON-LD schema');

    // Check for Duplicate Meta Tags
    const metaTags = [...html.matchAll(/<meta\s+[^\s>][^>]*>/gi)].map(m => m[0].toLowerCase().trim());
    const seenMeta = new Set();
    metaTags.forEach(tag => {
        if (seenMeta.has(tag)) {
            issues.push(`Duplicate meta tag found: ${tag}`);
        }
        seenMeta.add(tag);
    });

    // Check JSON-LD Syntax Validity (all JSON-LD blocks)
    const jsonLdMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)];
    if (jsonLdMatches.length > 0) {
        jsonLdMatches.forEach((m, idx) => {
            try {
                const parsed = JSON.parse(m[1]);
                if (!parsed || (Array.isArray(parsed) && parsed.length === 0) || (typeof parsed === 'object' && Object.keys(parsed).length === 0)) {
                    issues.push(`JSON-LD schema #${idx + 1} is empty`);
                }
            } catch (e) {
                issues.push(`Malformed JSON-LD schema #${idx + 1} syntax: ${e.message}`);
            }
        });
    } else if (!NO_ADS_PAGES.has(relPath)) {
        issues.push('Missing JSON-LD structured data script');
    }

    // Specialized Check for Tournaments
    if (relPath.startsWith('tournament-') && relPath.endsWith('.html')) {
        if (!html.includes('"@type": "SportsEvent"')) issues.push('Tournament page missing SportsEvent Schema.org type');
        if (!html.includes('hub-tournaments-og.jpg')) issues.push('Tournament page missing dedicated hub-tournaments-og.jpg OG image');
    }
    if (relPath === 'tournament-community-kickoff-2026.html' && !html.includes('"addressRegion": "KY"')) {
        issues.push('Community Kickoff 2026 missing Elizabethtown, KY addressRegion in JSON-LD');
    }

    if (relPath === 'tournaments.html') {
        if (!html.includes('"@type": "ItemList"')) issues.push('Tournaments hub missing ItemList Schema.org type');
        if (!html.includes('hub-tournaments-og.jpg')) issues.push('Tournaments hub missing dedicated hub-tournaments-og.jpg OG image');
    }
    if (['clubs.html', 'ages.html', 'leagues.html', 'tournaments.html'].includes(relPath)) {
        if (!html.includes('aria-current="page"')) issues.push('Directory hub nav missing literal aria-current="page" attribute');
    }

    return { relPath, issues };
}

function collectHtmlFiles(dir, results = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectHtmlFiles(fullPath, results);
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
            results.push(fullPath);
        }
    }
    return results;
}

function verifyHeadersFile(emptyTournamentRoutes) {
    const headersPath = path.join(DIST_DIR, '_headers');
    if (!fs.existsSync(headersPath)) {
        return ['Missing _headers file in dist/'];
    }
    const raw = fs.readFileSync(headersPath, 'utf8').replace(/\r\n/g, '\n');
    const blocks = raw.split(/\n{2,}/);
    const expectedStrictRoutes = ['/404', '/privacy-policy', '/cookie-policy', ...emptyTournamentRoutes];
    const headerIssues = [];

    for (const route of expectedStrictRoutes) {
        const block = blocks.find((b) => b.split('\n')[0].trim() === route);
        if (!block) {
            headerIssues.push(`_headers missing strict CSP block for ${route}`);
            continue;
        }
        if (!block.includes('! Content-Security-Policy')) {
            headerIssues.push(`_headers block for ${route} missing ! Content-Security-Policy detach rule`);
        }
        if (!block.includes("script-src 'self' https://static.cloudflareinsights.com;")) {
            headerIssues.push(`_headers block for ${route} must allow static.cloudflareinsights.com without unsafe-inline`);
        }
        if (block.includes('googlesyndication.com')) {
            headerIssues.push(`_headers block for ${route} must not include AdSense origins`);
        }
    }
    if (!raw.includes('/assets/*') || !raw.includes('Cache-Control:')) {
        headerIssues.push('_headers missing /assets/* Cache-Control rule');
    }
    return headerIssues;
}

function verifyAllDistFiles() {
    console.log("🔍 Scanning generated HTML files and _headers in dist/ for metadata, security & AdSense compliance...");
    if (!fs.existsSync(DIST_DIR)) {
        console.error("❌ dist/ directory does not exist! Run npm run build first.");
        process.exit(1);
    }

    const files = collectHtmlFiles(DIST_DIR);
    console.log(`Found ${files.length} HTML files in dist/.`);

    let failureCount = 0;
    const emptyTournamentRoutes = [];
    files.forEach(filePath => {
        const { relPath, issues } = checkFileMetadata(filePath);
        if (relPath.startsWith('tournament-') && relPath.endsWith('.html')) {
            const html = fs.readFileSync(filePath, 'utf8');
            if (html.includes('empty-state-card')) {
                emptyTournamentRoutes.push(`/${relPath.slice(0, -'.html'.length)}`);
            }
        }
        if (issues.length > 0) {
            failureCount++;
            console.error(`❌ ${relPath}: ${issues.join(', ')}`);
        }
    });

    const headerIssues = verifyHeadersFile(emptyTournamentRoutes);
    if (headerIssues.length > 0) {
        failureCount++;
        console.error(`❌ _headers: ${headerIssues.join(', ')}`);
    }

    if (failureCount === 0) {
        console.log(`✅ ALL ${files.length} HTML files and _headers passed metadata, security, and AdSense verification!`);
    } else {
        console.error(`💥 ${failureCount} verification failure(s) out of ${files.length} files.`);
        process.exit(1);
    }
}

verifyAllDistFiles();

