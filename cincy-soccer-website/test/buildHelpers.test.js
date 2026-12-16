/**
 * Unit tests for pure helpers exported from `../build.js` (titles, league summary grammar, `buildCsp`,
 * narrative builders, and `?v=` asset hashing). Note: `_headers` detach blocks are verified by `verify_dist_metadata.js`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const {
    formatTeamTitle,
    formatTournamentTitle,
    formatLeagueSummary,
    buildCsp,
    hashAsset,
    buildDivisionDescription,
    buildClubFallbackDescription
} = require('../build.js');
const { sanitizeExternalUrl, safeJsonLd } = require('../securityHelpers.js');
const { makePagePath } = require('../urlHelpers.js');

test('formatTeamTitle and formatTournamentTitle keep page titles concise within SEO limits', () => {
    const shortTeam = formatTeamTitle('Kings Hammer B12', 'Kings Hammer', { label: 'Boys U13' });
    assert.equal(shortTeam, 'Kings Hammer B12 (Boys U13)');

    const longTeam = formatTeamTitle(
        'Very Long Club Name Academy Premiere Elite Squad',
        'Very Long Club Name',
        { label: 'Boys U14' }
    );
    assert.ok(longTeam.length <= 38);

    const shortTourn = formatTournamentTitle({ name: 'Spring Classic' });
    assert.equal(shortTourn, 'Spring Classic Schedules');

    const longTourn = formatTournamentTitle({ name: 'Greater Cincinnati Invitational Autumn Championship Cup' });
    assert.ok(longTourn.length <= 38);
    assert.ok(longTourn.endsWith('...'));
});

test('formatLeagueSummary formats 0, 1, 2, and 3+ active leagues grammatically', () => {
    assert.equal(formatLeagueSummary([]), 'local leagues');
    assert.equal(formatLeagueSummary([{ info: { id: 'CPL' } }]), 'CPL');
    assert.equal(formatLeagueSummary([{ info: { id: 'CPL' } }, { info: { id: 'BPYSL' } }]), 'CPL and BPYSL');
    assert.equal(
        formatLeagueSummary([{ info: { id: 'CPL' } }, { info: { id: 'BPYSL' } }, { info: { id: 'OSSL' } }]),
        'CPL, BPYSL, and OSSL'
    );
});

test('buildCsp differentiates content routes, strict 404/empty routes, and legal routes cleanly', () => {
    const contentCsp = buildCsp({ allowAdSenseScripts: true, allowInlineStyle: true });
    assert.match(contentCsp, /https:\/\/\*\.googlesyndication\.com/);
    assert.match(contentCsp, /https:\/\/\*\.doubleclick\.net/);
    assert.match(contentCsp, /https:\/\/\*\.gstatic\.com/);

    const strict404Csp = buildCsp({ allowAdSenseScripts: false, allowInlineStyle: false });
    assert.match(strict404Csp, /script-src 'self' https:\/\/static\.cloudflareinsights\.com;/);
    assert.match(strict404Csp, /connect-src 'self' https:\/\/cloudflareinsights\.com;/);
    assert.match(strict404Csp, /style-src 'self';/);
    assert.doesNotMatch(strict404Csp, /'unsafe-inline'/);
    assert.doesNotMatch(strict404Csp, /googlesyndication\.com/);

    const legalCsp = buildCsp({ allowAdSenseScripts: false, allowInlineStyle: true });
    assert.match(legalCsp, /script-src 'self' https:\/\/static\.cloudflareinsights\.com;/);
    assert.match(legalCsp, /style-src 'self' 'unsafe-inline';/);
    assert.doesNotMatch(legalCsp, /googlesyndication\.com/);
});

test('buildDivisionDescription and buildClubFallbackDescription generate deterministic narrative copy', () => {
    const sampleTeams = [
        { CLUB: 'Kings Hammer', LEAGUE: 'CPL' },
        { CLUB: 'Ohio Elite', LEAGUE: 'BPYSL' }
    ];
    const divDesc = buildDivisionDescription('Boys U14', sampleTeams);
    assert.match(divDesc, /Boys U14/);
    assert.match(divDesc, /2/);
    assert.match(divDesc, /CPL and BPYSL/);

    const clubDesc = buildClubFallbackDescription('Test FC', sampleTeams);
    assert.match(clubDesc, /Test FC/);
    assert.match(clubDesc, /2/);
});

test('hashAsset computes 8-char SHA-256 hashes and renders versioned CSS/JS links', async () => {
    const cssHash = hashAsset('assets/site.css');
    const jsHash = hashAsset('assets/site.js');
    assert.match(cssHash, /^[0-9a-f]{8}$/);
    assert.match(jsHash, /^[0-9a-f]{8}$/);
    assert.equal(hashAsset('assets/does-not-exist.xyz'), '');

    const headHtml = await ejs.renderFile(path.join(__dirname, '../partials/head.ejs'), {
        title: 'Test',
        description: 'Desc',
        canonicalUrl: 'https://cincinnati.soccer/404',
        type: 'notfound',
        noAds: true,
        assetHashes: { css: cssHash, js: jsHash },
        domain: 'https://cincinnati.soccer',
        isoDate: '2026-12-15T00:00:00.000Z',
        currentSeason: 'Fall 2026',
        makePagePath,
        safeJsonLd,
        sanitizeExternalUrl
    });
    assert.ok(headHtml.includes(`/assets/site.css?v=${cssHash}`));

    const scriptHtml = await ejs.renderFile(path.join(__dirname, '../partials/search-script.ejs'), {
        assetHashes: { css: cssHash, js: jsHash }
    });
    assert.ok(scriptHtml.includes(`/assets/site.js?v=${jsHash}`));
});
