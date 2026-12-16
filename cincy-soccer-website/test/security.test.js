/**
 * Security, XSS escaping, and AdSense invariant tests for `../securityHelpers.js`, `partials/ad-slot.ejs`,
 * `partials/head.ejs`, and all page + hub EJS templates using adversarial HTML/script/scheme payloads.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');

const { sanitizeExternalUrl, safeJsonLd, isSafeSearchUrl, decodeBasicEntities, escapeHtml } = require('../securityHelpers');
const { makeSlug, makePagePath, makeAgePath } = require('../urlHelpers');
const { formatDivisionLabel, parseVenueAddress, isPastTournament } = require('../displayHelpers');

test('sanitizeExternalUrl accepts http/https and rejects dangerous schemes', () => {
    assert.equal(sanitizeExternalUrl(' https://example.com/path?a=1 '), 'https://example.com/path?a=1');
    assert.equal(sanitizeExternalUrl('http://example.org'), 'http://example.org/');
    assert.equal(sanitizeExternalUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeExternalUrl('JavaScript:alert(1)'), '');
    assert.equal(sanitizeExternalUrl('vbscript:msgbox(1)'), '');
    assert.equal(sanitizeExternalUrl('file:///C:/Windows/win.ini'), '');
    assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), '');
    assert.equal(sanitizeExternalUrl('//evil.example/phish'), '');
    assert.equal(sanitizeExternalUrl('   '), '');
    assert.equal(sanitizeExternalUrl(null), '');
});

test('safeJsonLd escapes closing script tags while remaining valid JSON', () => {
    const payload = {
        name: 'Team </script><script>alert(1)</script> & Co',
        desc: 'Test > < \u2028\u2029'
    };
    const serialized = safeJsonLd(payload);
    assert.doesNotMatch(serialized, /<\/script>/i);
    assert.doesNotMatch(serialized, /[<>]/);

    const parsed = JSON.parse(serialized);
    assert.equal(parsed.name, payload.name);
    assert.equal(parsed.desc, payload.desc);
});

test('isSafeSearchUrl allows root-relative and http/https URLs but blocks //, backslash, and scheme bypasses', () => {
    assert.equal(isSafeSearchUrl('/team-foo'), true);
    assert.equal(isSafeSearchUrl('https://cincinnati.soccer/clubs'), true);
    assert.equal(isSafeSearchUrl('//evil.com/steal'), false);
    assert.equal(isSafeSearchUrl('/\\evil.com/steal'), false);
    assert.equal(isSafeSearchUrl('/\t/evil.com/steal'), false);
    assert.equal(isSafeSearchUrl('/\n//evil.com/steal'), false);
    assert.equal(isSafeSearchUrl('javascript:alert(1)'), false);
    assert.equal(isSafeSearchUrl('data:text/html,hi'), false);
});

test('decodeBasicEntities decodes standard HTML entities accurately', () => {
    assert.equal(decodeBasicEntities('Lord&#39;s Gym &amp; &quot;Friends&quot;'), 'Lord\'s Gym & "Friends"');
});

test('escapeHtml escapes HTML special characters safely', () => {
    assert.equal(escapeHtml('<script>"Lord\'s & Co"</script>'), '&lt;script&gt;&quot;Lord&#39;s &amp; Co&quot;&lt;/script&gt;');
});

test('EJS head, template, team_template, and tournament_template escape adversarial inputs and fail closed on unsafe URLs', async () => {
    const headPath = path.join(__dirname, '../partials/head.ejs');
    const renderedHead = await ejs.renderFile(headPath, {
        title: 'Evil </script><script>alert(1)</script>',
        description: 'Desc " onclick="alert(1)" <script>bad()</script>',
        canonicalUrl: 'https://cincinnati.soccer/team-test',
        type: 'team',
        teamName: 'FC "</script><script>alert(1)</script>',
        teamRows: [{ CLUB: 'Club "XSS"', DIVISION: 'Boys U11', LEAGUE: 'CPL' }],
        domain: 'https://cincinnati.soccer',
        isoDate: '2026-12-14T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        makePagePath,
        safeJsonLd,
        sanitizeExternalUrl
    });

    assert.doesNotMatch(renderedHead, /<script>alert\(1\)<\/script>/i);
    assert.doesNotMatch(renderedHead, /" onclick="alert\(1\)/);
    assert.match(renderedHead, /(?:&quot;|&#34;) onclick=(?:&quot;|&#34;)alert\(1\)(?:&quot;|&#34;)/);

    const renderedSportsEventHead = await ejs.renderFile(headPath, {
        title: 'Tournament Test',
        description: 'Tournament desc',
        canonicalUrl: 'https://cincinnati.soccer/tournament-test',
        type: 'tournament',
        tournament: {
            name: 'Spring Cup',
            hostClub: 'Host FC',
            url: 'javascript:alert(1)',
            website: 'javascript:alert(2)',
            venues: [{ name: 'Park', city: 'Elizabethtown, KY' }]
        },
        domain: 'https://cincinnati.soccer',
        isoDate: '2026-12-14T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        makePagePath,
        parseVenueAddress,
        isPastTournament,
        safeJsonLd,
        sanitizeExternalUrl
    });
    assert.doesNotMatch(renderedSportsEventHead, /javascript:alert/i);
    assert.doesNotMatch(renderedSportsEventHead, /tournaments\.html/);
    assert.match(renderedSportsEventHead, /"addressRegion": "KY"/);
    assert.doesNotMatch(renderedSportsEventHead, /FAQPage/);

    const renderedHomeHead = await ejs.renderFile(headPath, {
        title: 'Cincinnati Youth Soccer Directory',
        description: 'Home desc',
        canonicalUrl: 'https://cincinnati.soccer/',
        type: 'website',
        domain: 'https://cincinnati.soccer',
        isoDate: '2026-12-14T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        makePagePath,
        safeJsonLd,
        sanitizeExternalUrl
    });
    assert.doesNotMatch(renderedHomeHead, /FAQPage/);
    assert.match(renderedHomeHead, /\/assets\/site\.css/);

    const tplPath = path.join(__dirname, '../template.ejs');
    const renderedTpl = await ejs.renderFile(tplPath, {
        title: "Lord's Gym",
        type: 'club',
        description: 'Club desc',
        canonicalUrl: 'https://cincinnati.soccer/club-lord-s-gym',
        domain: 'https://cincinnati.soccer',
        lastUpdated: 'December 14, 2026',
        isoDate: '2026-12-14T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        teams: [{
            TEAM_NAME: 'Team <b>XSS</b>',
            CLUB: "Lord's Gym",
            DIVISION: 'Boys U11',
            LEAGUE: 'CPL'
        }],
        seasonInfo: 'Spring 2027',
        seasonLink: 'javascript:alert(1)',
        leagueWebsite: ' //evil.example ',
        leagueAbout: null,
        clubAbout: 'About <img src=x onerror=alert(1)>',
        clubWebsite: 'javascript:alert(2)',
        divisionAbout: null,
        makeSlug,
        makePagePath,
        makeAgePath,
        normalizeDivision: () => ({ gender: 'Boys', age: 'U11', label: 'Boys U11' }),
        sanitizeExternalUrl,
        escapeHtml,
        safeJsonLd
    });

    assert.doesNotMatch(renderedTpl, /javascript:alert/i);
    assert.doesNotMatch(renderedTpl, /\/\/evil\.example/);
    assert.doesNotMatch(renderedTpl, /<img src=x onerror=alert\(1\)>/i);
    assert.match(renderedTpl, /&lt;b&gt;XSS&lt;\/b&gt;/);
    assert.doesNotMatch(renderedTpl, /&amp;#39;/);
    assert.match(renderedTpl, /Lord&#39;s Gym/);
    assert.match(renderedTpl, /href="\/team-team-b-xss-b"/);
    assert.match(renderedTpl, /href="\/club-lord-s-gym"/);
    assert.match(renderedTpl, /href="\/boys-u11"/);

    const teamTplPath = path.join(__dirname, '../team_template.ejs');
    const renderedTeamTpl = await ejs.renderFile(teamTplPath, {
        title: "Lord's Gym BU10",
        teamName: "Lord's Gym BU10",
        type: 'team',
        description: 'Team desc',
        canonicalUrl: 'https://cincinnati.soccer/team-test',
        domain: 'https://cincinnati.soccer',
        lastUpdated: 'December 14, 2026',
        isoDate: '2026-12-14T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        teamRows: [{
            TEAM_NAME: "Lord's Gym BU10",
            CLUB: "Lord's Gym",
            DIVISION: 'Boys U10',
            LEAGUE: 'CPL',
            SCHEDULE_LINK: 'javascript:alert(9)'
        }],
        tournaments: [{
            id: 'spring-cup',
            name: 'Spring <Cup>',
            division: 'U10',
            dates: 'May 1-3',
            scheduleLink: 'data:text/html,xss'
        }],
        makeSlug,
        makePagePath,
        makeAgePath,
        normalizeDivision: () => ({ gender: 'Boys', age: 'U10', label: 'Boys U10' }),
        formatDivisionLabel,
        leaguesConfig: [{ id: 'CPL', name: 'Cardinal Premier League' }],
        sanitizeExternalUrl,
        escapeHtml,
        safeJsonLd
    });
    assert.doesNotMatch(renderedTeamTpl, /javascript:alert/i);
    assert.doesNotMatch(renderedTeamTpl, /data:text\/html/i);
    assert.doesNotMatch(renderedTeamTpl, /<style\b/i);
    assert.doesNotMatch(renderedTeamTpl, /\bonkeyup=/i);
    assert.match(renderedTeamTpl, /\/assets\/site\.js/);
    assert.match(renderedTeamTpl, /Spring &lt;Cup&gt;/);
    assert.match(renderedTeamTpl, /href="\/club-lord-s-gym"/);
    assert.match(renderedTeamTpl, /href="\/boys-u10"/);

    const tournTplPath = path.join(__dirname, '../tournament_template.ejs');
    const renderedTournTpl = await ejs.renderFile(tournTplPath, {
        title: 'Spring Cup',
        description: 'Tourn desc',
        canonicalUrl: 'https://cincinnati.soccer/tournament-spring',
        type: 'tournament',
        domain: 'https://cincinnati.soccer',
        lastUpdated: 'December 14, 2026',
        isoDate: '2026-12-14T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        tournament: {
            id: 'spring-cup',
            name: 'Spring "Cup"',
            dates: 'May 1-3',
            startDate: '2027-05-01',
            endDate: '2027-05-03',
            hostClub: 'Host FC',
            url: 'javascript:alert(3)',
            website: 'vbscript:msgbox(1)',
            venues: [{ name: 'Park', city: 'Cincinnati, OH' }],
            about: 'About <script>x()</script>'
        },
        divisionsList: [{
            name: 'BU10 "Gold"',
            teams: [{ TEAM_NAME: 'Team "X"', CLUB: 'Club "Y"', IS_LOCAL_CLUB: 'true' }]
        }],
        makeSlug,
        makePagePath,
        makeAgePath,
        normalizeDivision: () => ({ gender: 'Boys', age: 'U10', label: 'Boys U10' }),
        formatDivisionLabel,
        parseVenueAddress,
        isPastTournament,
        sanitizeExternalUrl,
        escapeHtml,
        safeJsonLd
    });
    assert.doesNotMatch(renderedTournTpl, /javascript:alert/i);
    assert.doesNotMatch(renderedTournTpl, /vbscript:msgbox/i);
    assert.doesNotMatch(renderedTournTpl, /<script>x\(\)<\/script>/i);
    assert.doesNotMatch(renderedTournTpl, /<style\b/i);
    assert.match(renderedTournTpl, /href="\/team-team-x"/);
    assert.match(renderedTournTpl, /href="\/club-club-y"/);

    const notFoundTplPath = path.join(__dirname, '../404_template.ejs');
    const renderedNotFound = await ejs.renderFile(notFoundTplPath, {
        title: 'Page Not Found',
        description: 'Missing page desc',
        canonicalUrl: 'https://cincinnati.soccer/404',
        type: 'notfound',
        noAds: true,
        domain: 'https://cincinnati.soccer',
        lastUpdated: 'December 14, 2026',
        isoDate: '2026-12-14T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        currentYear: 2026,
        makeSlug,
        makePagePath,
        makeAgePath,
        sanitizeExternalUrl,
        safeJsonLd
    });
    assert.doesNotMatch(renderedNotFound, /adsbygoogle\.js|ca-pub-/);
    assert.doesNotMatch(renderedNotFound, /BreadcrumbList/);
    assert.doesNotMatch(renderedNotFound, /<style\b/i);
    assert.doesNotMatch(renderedNotFound, /\bonkeyup=/i);
    assert.match(renderedNotFound, /\/assets\/site\.css/);
    assert.match(renderedNotFound, /\/assets\/site\.js/);
});

test('ad-slot.ejs, head.ejs, and empty tournament_template enforce fixed-dimension zero-CLS AdSense rules', async () => {
    const adSlotPath = path.join(__dirname, '../partials/ad-slot.ejs');
    const renderedSlot = await ejs.renderFile(adSlotPath, {
        variant: 'list-mid',
        slotId: '1647826729',
        lazy: true,
        hideOnFilter: true,
        gridSpan: true,
        adsense: { client: 'ca-pub-7915021068737339' }
    });
    assert.match(renderedSlot, /class="ad-slot ad-slot--list-mid ad-slot--grid-span"/);
    assert.match(renderedSlot, /data-hide-on-filter/);
    assert.match(renderedSlot, /data-ad-client="ca-pub-7915021068737339"/);
    assert.match(renderedSlot, /data-ad-slot="1647826729"/);
    assert.match(renderedSlot, /data-ad-lazy="true"/);
    assert.doesNotMatch(renderedSlot, /data-ad-format=/i);
    assert.doesNotMatch(renderedSlot, /data-full-width-responsive=/i);
    assert.doesNotMatch(renderedSlot, /<script\b/i);

    const suppressedSlot = await ejs.renderFile(adSlotPath, {
        variant: 'home-footer',
        slotId: '6389192521',
        noAds: true,
        adsense: { client: 'ca-pub-7915021068737339' }
    });
    assert.equal(suppressedSlot.trim(), '');

    const missingSlotId = await ejs.renderFile(adSlotPath, {
        variant: 'home-footer',
        slotId: ''
    });
    assert.equal(missingSlotId.trim(), '');

    const headPath = path.join(__dirname, '../partials/head.ejs');
    const renderedHead = await ejs.renderFile(headPath, {
        title: 'Home',
        description: 'Desc',
        canonicalUrl: 'https://cincinnati.soccer/',
        type: 'website',
        domain: 'https://cincinnati.soccer',
        isoDate: '2026-12-15T00:00:00.000Z',
        currentSeason: 'Fall 2026',
        makePagePath,
        safeJsonLd,
        sanitizeExternalUrl
    });
    assert.match(renderedHead, /data-overlays="bottom"/);
    assert.doesNotMatch(renderedHead, /rel="preconnect" href="https:\/\/pagead2\.googlesyndication\.com"/);

    const tournTplPath = path.join(__dirname, '../tournament_template.ejs');
    const emptyTourn = await ejs.renderFile(tournTplPath, {
        title: 'Pending Cup',
        description: 'Desc',
        canonicalUrl: 'https://cincinnati.soccer/tournament-pending',
        type: 'tournament',
        noAds: true,
        adsense: { client: 'ca-pub-7915021068737339', slots: { listMid: '1647826729', listFooter: '2449947515' } },
        domain: 'https://cincinnati.soccer',
        lastUpdated: 'December 15, 2026',
        isoDate: '2026-12-15T00:00:00.000Z',
        currentSeason: 'Fall 2026',
        currentYear: 2026,
        tournament: {
            id: 'pending-cup',
            name: 'Pending Cup',
            dates: 'Oct 10-12',
            startDate: '2026-10-10',
            endDate: '2026-10-12',
            venues: [{ name: 'Park', city: 'Cincinnati, OH' }],
            about: 'Pending.'
        },
        divisionsList: [],
        makeSlug,
        makePagePath,
        makeAgePath,
        normalizeDivision: () => ({ gender: 'Boys', age: 'U10', label: 'Boys U10' }),
        formatDivisionLabel,
        parseVenueAddress,
        isPastTournament,
        sanitizeExternalUrl,
        escapeHtml,
        safeJsonLd
    });
    assert.doesNotMatch(emptyTourn, /adsbygoogle\.js|ca-pub-|<ins class="adsbygoogle"/);
});

test('all 5 hub templates (index, clubs, ages, leagues, tournaments) escape adversarial inputs and block unsafe URLs', async () => {
    const common = {
        domain: 'https://cincinnati.soccer',
        lastUpdated: 'December 15, 2026',
        isoDate: '2026-12-15T00:00:00.000Z',
        currentSeason: 'Spring 2027',
        currentYear: 2027,
        adsense: {
            client: 'ca-pub-7915021068737339',
            slots: { homeFooter: '6389192521', teamPrimary: '5076110857', listMid: '1647826729', listFooter: '2449947515' }
        },
        makeSlug,
        makePagePath,
        makeAgePath,
        sanitizeExternalUrl,
        safeJsonLd
    };

    const indexHtml = await ejs.renderFile(path.join(__dirname, '../index_template.ejs'), {
        ...common,
        title: 'Home <script>x()</script>',
        description: 'Home " onclick="bad()"',
        canonicalUrl: 'https://cincinnati.soccer/',
        type: 'website',
        boysGroups: ['Boys U11'],
        girlsGroups: ['Girls U11'],
        ageGroupCount: 2,
        clubsGroups: ['Club <XSS>'],
        clubCounts: { 'Club <XSS>': 3 },
        leaguesData: [{ info: { id: 'CPL', name: 'CPL' }, teams: [{}] }],
        activeLeagueSummary: 'CPL & <script>bad()</script>',
        tournamentsData: [],
        teams: ['Team A']
    });
    assert.doesNotMatch(indexHtml, /<script>x\(\)<\/script>|<script>bad\(\)<\/script>|" onclick="bad\(\)/i);
    assert.match(indexHtml, /data-ad-slot="6389192521"/);

    const clubsHtml = await ejs.renderFile(path.join(__dirname, '../clubs_template.ejs'), {
        ...common,
        title: 'Clubs',
        description: 'Clubs desc',
        canonicalUrl: 'https://cincinnati.soccer/clubs',
        type: 'clubs',
        clubsGroups: ['FC "<img src=x onerror=alert(1)>'],
        clubCounts: { 'FC "<img src=x onerror=alert(1)>': 2 }
    });
    assert.doesNotMatch(clubsHtml, /<img src=x onerror=alert\(1\)>/i);
    assert.match(clubsHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);

    const agesHtml = await ejs.renderFile(path.join(__dirname, '../ages_template.ejs'), {
        ...common,
        title: 'Divisions',
        description: 'Ages desc',
        canonicalUrl: 'https://cincinnati.soccer/ages',
        type: 'ages',
        boysGroups: ['Boys U11'],
        girlsGroups: ['Girls U12']
    });
    assert.match(agesHtml, /href="\/boys-u11"/);
    assert.match(agesHtml, /href="\/girls-u12"/);
    assert.match(agesHtml, /data-ad-slot="1647826729"/);

    const leaguesHtml = await ejs.renderFile(path.join(__dirname, '../leagues_template.ejs'), {
        ...common,
        title: 'Leagues',
        description: 'Leagues desc',
        canonicalUrl: 'https://cincinnati.soccer/leagues',
        type: 'leagues',
        leaguesData: [{ info: { id: 'CPL', name: 'League <script>y()</script>', season: 'Spring "2027"' }, teams: [] }]
    });
    assert.doesNotMatch(leaguesHtml, /<script>y\(\)<\/script>/i);
    assert.match(leaguesHtml, /League &lt;script&gt;y\(\)&lt;\/script&gt;/);

    const tournamentsHubHtml = await ejs.renderFile(path.join(__dirname, '../tournaments_template.ejs'), {
        ...common,
        title: 'Tournaments',
        description: 'Tourneys desc',
        canonicalUrl: 'https://cincinnati.soccer/tournaments',
        type: 'tournaments',
        isPastTournament,
        parseVenueAddress,
        tournamentsData: [{
            id: 'cup-1',
            name: 'Cup <script>z()</script>',
            dates: 'May 1-3',
            startDate: '2027-05-01',
            endDate: '2027-05-03',
            hostClub: 'Host "FC"',
            url: 'javascript:alert(1)',
            website: 'data:text/html,evil',
            venues: [{ name: 'Park', city: 'Cincinnati, OH' }],
            about: 'About <img src=x>'
        }]
    });
    assert.doesNotMatch(tournamentsHubHtml, /javascript:alert|data:text\/html|<script>z\(\)<\/script>|<img src=x>/i);
    assert.match(tournamentsHubHtml, /Cup &lt;script&gt;z\(\)&lt;\/script&gt;/);
});
