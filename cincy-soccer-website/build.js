/**
 * Static site generator for cincinnati.soccer (`npm run build`).
 * Reads `data/` configs/CSVs, compiles EJS templates + hashed assets + SEO/Cloudflare edge files into `dist/`,
 * and automatically invokes `verify_dist_metadata.js` and `validate_sitemap.js`.
 * Guarded by `require.main === module` so pure helper functions can be unit-tested cleanly.
 */
const fs = require('fs-extra');
const crypto = require('crypto');
const csv = require('csv-parser');
const ejs = require('ejs');
const path = require('path');

// 1. CONFIGURATION & PATHS
const TEAMS_FILE = path.join(__dirname, '../data/clean_teams.csv');
const TOURNAMENT_TEAMS_FILE = path.join(__dirname, '../data/clean_tournament_teams.csv');
const TEMPLATE_FILE = path.join(__dirname, 'template.ejs');
const HOMEPAGE_TEMPLATE = path.join(__dirname, 'index_template.ejs');
const TEAM_TEMPLATE = path.join(__dirname, 'team_template.ejs');
const TOURNAMENTS_TEMPLATE = path.join(__dirname, 'tournaments_template.ejs');
const TOURNAMENT_TEMPLATE = path.join(__dirname, 'tournament_template.ejs');
const NOT_FOUND_TEMPLATE = path.join(__dirname, '404_template.ejs');
const OUTPUT_DIR = path.join(__dirname, 'dist');
const DOMAIN = 'https://cincinnati.soccer';

const d = new Date();
const CURRENT_YEAR = d.getFullYear();
const formattedDate = d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
const isoDate = d.toISOString();

const CONFIG = require(path.join(__dirname, '../data/config.js'));
const CURRENT_SEASON = CONFIG.currentSeason;
const ADSENSE_CONFIG = CONFIG.adsense || null;

// Append 8-char SHA-256 hashes as `?v=` query params so `/assets/*` 24h edge caching safely busts on deploy.
function hashAsset(relPath) {
    const fullPath = path.join(__dirname, relPath);
    if (!fs.existsSync(fullPath)) return '';
    return crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex').slice(0, 8);
}
const ASSET_HASHES = {
    css: hashAsset('assets/site.css'),
    js: hashAsset('assets/site.js')
};
const LEAGUES_CONFIG = require(path.join(__dirname, '../data/leagues.js'));
const TOURNAMENTS_CONFIG = require(path.join(__dirname, '../data/tournaments.js'));
const CLUBS_CONFIG = require(path.join(__dirname, '../data/clubs.json'));
const { buildClubAliasesMap, getNormalizedTeamKey } = require(path.join(__dirname, '../data/teamCanonicalizer.js'));
const { sanitizeExternalUrl, safeJsonLd, escapeHtml } = require('./securityHelpers.js');
const {
    sortAgeGroups,
    formatDivisionLabel,
    parseVenueAddress,
    isPastTournament
} = require('./displayHelpers.js');
const {
    makeSlug,
    makeLegacySlug,
    makePagePath,
    makeAgeSlug,
    makeAgePath
} = require('./urlHelpers.js');

const CLUB_MAPPINGS_PATH = path.join(__dirname, '../cincy-soccer-scraper/club_mappings.json');
let CLUB_MAPPINGS = {};
if (fs.existsSync(CLUB_MAPPINGS_PATH)) {
    CLUB_MAPPINGS = JSON.parse(fs.readFileSync(CLUB_MAPPINGS_PATH, 'utf-8'));
}
const clubAliasesMap = buildClubAliasesMap(CLUB_MAPPINGS);

// TRACKER FOR SITEMAP
const sitemapUrls = [];

function normalizeDivision(divisionString) {
    if (!divisionString) return { gender: 'Unknown', age: '', label: 'Unknown' };

    // Format: 'BU9Premier', 'GU10Gold', 'BU1415Black' (extracts raw age token; displayHelpers.formatDivisionLabel formats display slashes)
    const tcMatch = divisionString.match(/^([BG])(U\d+(?:\/\d+)?)/i);
    if (tcMatch) {
        const gender = tcMatch[1].toUpperCase() === 'B' ? 'Boys' : 'Girls';
        const age = tcMatch[2].toUpperCase();
        return { gender: gender, age: age, label: `${gender} ${age}` };
    }

    const parts = divisionString.split(/\s+/);
    let genderRaw = parts[0] || 'Unknown';
    let ageRaw = parts[1] || '';
    let gender = genderRaw;
    if (genderRaw === 'Male' || genderRaw === 'M' || genderRaw.toLowerCase().startsWith('b')) gender = 'Boys';
    if (genderRaw === 'Female' || genderRaw === 'F' || genderRaw === 'Women' || genderRaw.toLowerCase().startsWith('g')) gender = 'Girls';
    return { gender: gender, age: ageRaw, label: ageRaw ? `${gender} ${ageRaw}` : gender };
}

// === MAIN FACTORY ===
async function buildSite() {
    console.log("🏭 Website Factory starting...");

    // Reset Sitemap (add homepage first)
    sitemapUrls.length = 0;
    sitemapUrls.push(''); // Empty string = homepage

    const ageGroups = {};
    const clubGroups = {};
    const clubSlugMap = new Map();
    const leagueGroups = {};
    const teamGroups = {};

    LEAGUES_CONFIG.forEach(l => {
        leagueGroups[l.id] = { info: l, teams: [] };
    });

    // 1. LOAD TOURNAMENT DATA BEFORE TOUCHING dist/
    // Parsing both CSVs and checking collisions up front prevents partial/bad inputs from wiping a valid dist/.
    const tournamentDivisionsMap = {};
    const teamTournaments = {};

    TOURNAMENTS_CONFIG.forEach(t => {
        tournamentDivisionsMap[t.id] = [];
    });

    if (fs.existsSync(TOURNAMENT_TEAMS_FILE)) {
        await new Promise((resolve, reject) => {
            const rawDivisions = {};
            const stream = fs.createReadStream(TOURNAMENT_TEAMS_FILE);
            const parser = csv();
            stream.on('error', reject);
            parser.on('error', reject);
            parser
                .on('data', row => {
                    if (!row.TOURNAMENT || !row.TEAM_NAME) return;

                    const tId = row.TOURNAMENT;
                    const divName = row.DIVISION || 'Open Division';
                    const key = `${tId}|${divName}`;
                    if (!rawDivisions[key]) rawDivisions[key] = [];
                    rawDivisions[key].push(row);

                    // Index by 3 keys (raw, canonical normalized key, slug) to reconcile league vs. tournament naming.
                    const teamName = row.TEAM_NAME;
                    const normKey = getNormalizedTeamKey(teamName, row.CLUB, clubAliasesMap);
                    const slugKey = makeSlug(teamName);

                    if (!teamTournaments[teamName]) teamTournaments[teamName] = [];
                    if (!teamTournaments[normKey]) teamTournaments[normKey] = [];
                    if (!teamTournaments[slugKey]) teamTournaments[slugKey] = [];
                    
                    const tConfig = TOURNAMENTS_CONFIG.find(t => t.id === tId) || { name: tId };
                    const entry = {
                        id: tId,
                        name: tConfig.name,
                        dates: tConfig.dates,
                        division: divName,
                        scheduleLink: row.SCHEDULE_LINK,
                        platform: row.PLATFORM
                    };

                    teamTournaments[teamName].push(entry);
                    teamTournaments[normKey].push(entry);
                    teamTournaments[slugKey].push(entry);
                })
                .on('end', () => {
                    // Structure into divisionsList per tournament
                    Object.entries(rawDivisions).forEach(([key, teams]) => {
                        const [tId, divName] = key.split('|');
                        if (!tournamentDivisionsMap[tId]) tournamentDivisionsMap[tId] = [];
                        tournamentDivisionsMap[tId].push({
                            name: divName,
                            teams: teams
                        });
                    });

                    // Add team count to TOURNAMENTS_CONFIG objects
                    TOURNAMENTS_CONFIG.forEach(t => {
                        const divs = tournamentDivisionsMap[t.id] || [];
                        const count = divs.reduce((acc, d) => acc + d.teams.length, 0);
                        if (count > 0) {
                            t.teamCount = count;
                        }
                    });

                    resolve();
                });
            stream.pipe(parser);
        });
    }

    // 2. READ MASTER TEAMS DATA BEFORE CLEARING dist/
    await new Promise((resolve, reject) => {
        const stream = fs.createReadStream(TEAMS_FILE);
        const parser = csv();
        stream.on('error', reject);
        parser.on('error', reject);
        parser
            .on('data', (row) => {
                if (!row.TEAM_NAME) return;

                // Team slug collisions warn and merge into alternateNames (preserving legacy 301s);
                // club slug collisions fail the build loudly to prevent overwriting a club page.
                const teamSlug = makeSlug(row.TEAM_NAME);
                if (!teamGroups[teamSlug]) {
                    teamGroups[teamSlug] = {
                        slug: teamSlug,
                        displayName: row.TEAM_NAME,
                        alternateNames: new Set([row.TEAM_NAME]),
                        rows: []
                    };
                } else if (!teamGroups[teamSlug].alternateNames.has(row.TEAM_NAME)) {
                    teamGroups[teamSlug].alternateNames.add(row.TEAM_NAME);
                    console.warn(
                        `⚠️ Team slug collision "${teamSlug}": merging "${row.TEAM_NAME}" into "${teamGroups[teamSlug].displayName}".`
                    );
                }
                teamGroups[teamSlug].rows.push(row);

                if (row.LEAGUE && row.LEAGUE !== 'Tournament Play Only') {
                    const divInfo = normalizeDivision(row.DIVISION);
                    const ageKey = divInfo.label;
                    if (!ageGroups[ageKey]) ageGroups[ageKey] = [];
                    ageGroups[ageKey].push(row);

                    const leagueId = row.LEAGUE;
                    if (leagueGroups[leagueId]) {
                        leagueGroups[leagueId].teams.push(row);
                    }
                }

                const clubKey = row.CLUB;
                if (clubKey && clubKey !== 'Independent') {
                    const clubSlug = makeSlug(clubKey);
                    if (clubSlugMap.has(clubSlug) && clubSlugMap.get(clubSlug) !== clubKey) {
                        stream.destroy();
                        reject(new Error(
                            `Club slug collision detected: "${clubSlugMap.get(clubSlug)}" and "${clubKey}" both resolve to "${clubSlug}".`
                        ));
                        return;
                    }
                    clubSlugMap.set(clubSlug, clubKey);
                    if (!clubGroups[clubKey]) clubGroups[clubKey] = [];
                    clubGroups[clubKey].push(row);
                }
            })
            .on('end', resolve);
        stream.pipe(parser);
    });

    if (Object.keys(teamGroups).length === 0) {
        throw new Error('clean_teams.csv yielded 0 teams; aborting build before modifying dist/.');
    }

    console.log("📦 Master team data loaded.");

    // 3. SAFELY RESET dist/ AND COPY STATIC ASSETS & PAGES
    fs.emptyDirSync(OUTPUT_DIR);

    const assetsDir = path.join(__dirname, 'assets');
    if (fs.existsSync(assetsDir)) {
        fs.copySync(assetsDir, path.join(OUTPUT_DIR, 'assets'));
        console.log("🖼️  Assets copied.");
    }

    const staticRootFiles = [
        { src: path.join(__dirname, 'cookie-policy.html'), dest: 'cookie-policy.html' },
        { src: path.join(__dirname, 'privacy-policy.html'), dest: 'privacy-policy.html' },
        { src: path.join(__dirname, 'ads.txt'), dest: 'ads.txt' },
        { src: path.join(__dirname, 'assets', 'site.webmanifest'), dest: 'site.webmanifest' },
        { src: path.join(__dirname, 'assets', 'favicon.ico'), dest: 'favicon.ico' },
        { src: path.join(__dirname, 'assets', 'favicon.png'), dest: 'favicon.png' },
        { src: path.join(__dirname, 'assets', 'apple-touch-icon.png'), dest: 'apple-touch-icon.png' }
    ];
    for (const file of staticRootFiles) {
        if (fs.existsSync(file.src)) {
            fs.copyFileSync(file.src, path.join(OUTPUT_DIR, file.dest));
        }
    }

    // 4. GENERATE DYNAMIC PAGES
    await generateTeamPages(teamGroups, teamTournaments);
    await generatePages(ageGroups, 'age');
    await generatePages(clubGroups, 'club');
    await generateLeaguePages(leagueGroups);
    const emptyTournamentSlugs = await generateTournamentPages(TOURNAMENTS_CONFIG, tournamentDivisionsMap);
    await generateHomepage(ageGroups, clubGroups, leagueGroups, teamGroups, TOURNAMENTS_CONFIG);
    await generateNotFoundPage();

    // 5. GENERATE SEO FILES, HEADERS & REDIRECTS
    generateSitemap();
    generateRobotsTxt();
    generateHeaders(emptyTournamentSlugs);
    generateRedirects(teamGroups, clubGroups);

    // 6. VERIFY METADATA, SECURITY, ADSENSE, HEADERS & SITEMAP
    require('./verify_dist_metadata.js');
    require('./validate_sitemap.js');
}

function formatTeamTitle(teamName, clubName, divisionInfo) {
    let clean = (teamName || '').trim();

    // 1. Remove duplicate prefix if teamName repeats clubName
    if (clubName && clubName.length >= 4) {
        const escapedClub = clubName.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
        const pattern = new RegExp(`^${escapedClub}\\s+`, 'i');
        if (pattern.test(clean)) {
            const stripped = clean.replace(pattern, '').trim();
            if (stripped.length >= 5) {
                clean = stripped;
            }
        }
    }

    const MAX_TEAM_TITLE_LEN = 38;

    // 2. Short team names: append division info if it fits
    if (clean.length <= 24 && divisionInfo && divisionInfo.label && divisionInfo.label !== 'Unknown') {
        const candidate = `${clean} (${divisionInfo.label})`;
        if (candidate.length <= MAX_TEAM_TITLE_LEN) {
            return candidate;
        }
    }

    if (clean.length <= MAX_TEAM_TITLE_LEN) {
        return clean;
    }

    // 3. Truncate long team names at word boundary
    let truncated = clean.substring(0, MAX_TEAM_TITLE_LEN - 3);
    const lastSpace = truncated.lastIndexOf(' ');
    if (lastSpace > 12) {
        truncated = truncated.substring(0, lastSpace);
    }
    return `${truncated.trim()}...`;
}

async function generateTeamPages(teamGroups, teamTournaments) {
    for (const group of Object.values(teamGroups)) {
        const teamName = group.displayName;
        const rows = group.rows;
        const slug = `team-${group.slug}`;
        const filename = `${slug}.html`;
        
        const firstRow = rows[0] || {};
        const clubName = firstRow.CLUB && firstRow.CLUB !== 'Independent' ? firstRow.CLUB : '';
        const divisionInfo = normalizeDivision(firstRow.DIVISION);
        const leagueName = firstRow.LEAGUE || '';
        
        let pageTitle = formatTeamTitle(teamName, clubName, divisionInfo);

        const nameHash = teamName.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
        const descTemplates = [
            `Follow the ${teamName} youth soccer team${clubName ? ` from ${clubName}` : ''}. View schedules, standings, and tournament game info for their ${firstRow.DIVISION || ''} season in Cincinnati, OH.`,
            `Get the latest schedules and tournament updates for the ${teamName} soccer team. Competing in ${leagueName || 'Cincinnati youth soccer'}${clubName ? ` and representing ${clubName}` : ''} in Greater Cincinnati.`,
            `Official team page for ${teamName}${clubName ? `, a ${clubName} youth squad` : ''}. Explore their ${firstRow.DIVISION || ''} schedule, division standings, and tournament brackets.`
        ];
        let description = descTemplates[nameHash % descTemplates.length];
        
        const canonicalUrl = `${DOMAIN}/${slug}`;
        const rawTourneys = [];
        const lookupKeys = new Set([group.slug]);
        for (const variantName of group.alternateNames) {
            lookupKeys.add(variantName);
            lookupKeys.add(getNormalizedTeamKey(variantName, clubName, clubAliasesMap));
        }
        for (const key of lookupKeys) {
            if (teamTournaments && teamTournaments[key]) {
                rawTourneys.push(...teamTournaments[key]);
            }
        }

        const seenTourneys = new Set();
        const teamTourneys = [];
        for (const t of rawTourneys) {
            const key = `${t.id}|${t.division}`;
            if (!seenTourneys.has(key)) {
                seenTourneys.add(key);
                teamTourneys.push(t);
            }
        }

        const templateData = {
            title: pageTitle,
            teamName: teamName, // Pass original teamName for H1
            type: 'team',
            description: description,
            canonicalUrl: canonicalUrl,
            domain: DOMAIN,
            lastUpdated: formattedDate,
            isoDate: isoDate,
            currentSeason: CURRENT_SEASON,
            currentYear: CURRENT_YEAR,
            adsense: ADSENSE_CONFIG,
            assetHashes: ASSET_HASHES,
            teamRows: rows,
            tournaments: teamTourneys,
            makeSlug: makeSlug,
            makePagePath: makePagePath,
            makeAgePath: makeAgePath,
            normalizeDivision: normalizeDivision,
            formatDivisionLabel: formatDivisionLabel,
            leaguesConfig: LEAGUES_CONFIG,
            sanitizeExternalUrl: sanitizeExternalUrl,
            escapeHtml: escapeHtml,
            safeJsonLd: safeJsonLd
        };

        const pageHtml = await ejs.renderFile(TEAM_TEMPLATE, templateData, { cache: true });
        fs.writeFileSync(`${OUTPUT_DIR}/${filename}`, pageHtml);
        
        sitemapUrls.push(slug);
    }
    console.log(`✅ TEAM pages generated.`);
}

// Returns `{ joined, last }` for non-Oxford `"A, B and C"` lists; callers guard `items.length > 1`.
function splitListForGrammar(items) {
    const listCopy = [...items];
    const last = listCopy.pop() || '';
    return { joined: listCopy.join(', '), last };
}

function getAgeBracketContext(groupName, nameHash) {
    const lower = groupName.toLowerCase();
    const isHighSchool = ['high school', 'u15', 'u16', 'u17', 'u18', 'u19'].some(k => lower.includes(k));
    if (isHighSchool) {
        const hsPhrases = [
            "representing the peak of local youth competition as players transition towards collegiate exposure and advanced tactics.",
            "focusing on high-level match play, college recruitment, and preparing for the next level.",
            "where athletes refine their tactical understanding and showcase their elite talent."
        ];
        return hsPhrases[nameHash % hsPhrases.length];
    }
    if (['u7', 'u8', 'u9', 'u10'].some(k => lower.includes(k))) {
        const youthPhrases = [
            "focusing on technical foundations, early development, and building a lifelong love for the game.",
            "where the primary goals are individual skill mastery, confidence on the ball, and fun.",
            "providing a crucial stepping stone for grassroots players just beginning their competitive journeys."
        ];
        return youthPhrases[nameHash % youthPhrases.length];
    }
    const midPhrases = [
        "focusing on continued player development, tactical awareness, and competitive match play.",
        "bridging the gap between foundational skills and advanced, full-sided tactical execution.",
        "where competitive intensity increases alongside a continued emphasis on individual technical growth."
    ];
    return midPhrases[nameHash % midPhrases.length];
}

function buildDivisionDescription(groupName, teams) {
    const teamCount = teams.length;
    const nameHash = groupName.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);

    const leagues = [...new Set(teams.map(t => t.LEAGUE))].filter(l => l && l !== 'Tournament Play Only');
    let leagueStr = '';
    if (leagues.length === 1) {
        const singleLeagueDiv = [
            ` competing exclusively in the ${leagues[0]}`,
            ` participating strictly within the ${leagues[0]}`,
            ` focused primarily on ${leagues[0]} competition`
        ];
        leagueStr = singleLeagueDiv[nameHash % singleLeagueDiv.length];
    } else if (leagues.length > 1) {
        const { joined, last } = splitListForGrammar(leagues);
        const multiLeagueDiv = [
            ` spanning multiple development platforms including the ${joined} and ${last}`,
            ` playing across varied circuits such as the ${joined} and ${last}`,
            ` with representation in both the ${joined} and ${last}`
        ];
        leagueStr = multiLeagueDiv[nameHash % multiLeagueDiv.length];
    }

    const clubCounts = {};
    teams.forEach(t => {
        if (t.CLUB && t.CLUB !== 'Independent') {
            clubCounts[t.CLUB] = (clubCounts[t.CLUB] || 0) + 1;
        }
    });
    const topClubs = Object.entries(clubCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(entry => entry[0]);

    let clubStr = `. With teams representing communities across the city, `;
    if (topClubs.length === 1) {
        const oneClubDiv = [
            `. Led by strong participation from ${topClubs[0]}, `,
            `. With a major presence from ${topClubs[0]}, `,
            `. Highlighted by teams from ${topClubs[0]}, `
        ];
        clubStr = oneClubDiv[nameHash % oneClubDiv.length];
    } else if (topClubs.length > 1) {
        const { joined, last } = splitListForGrammar(topClubs);
        const multiClubDiv = [
            `. Featuring major developmental programs like ${joined} and ${last}, `,
            `. Spearheaded by massive clubs such as ${joined} and ${last}, `,
            `. Driven by organizations like ${joined} and ${last}, `
        ];
        clubStr = multiClubDiv[nameHash % multiClubDiv.length];
    }

    const divIntros = [
        `The Greater Cincinnati ${groupName} division is highly active for the current soccer season, featuring ${teamCount} local teams`,
        `This seasonal year, the ${groupName} bracket boasts a robust ${teamCount} active squads throughout Southwest Ohio,`,
        `Representing a highly competitive age group, there are currently ${teamCount} ${groupName} youth teams registered across Cincinnati,`
    ];
    const divOuttros = [
        ` Browse the directory below to find ${groupName} rosters, schedules, and club affiliations.`,
        ` Explore the comprehensive list below for all active teams in this bracket.`,
        ` Review local standings and schedule information via the team links provided below.`
    ];

    const selectedDivIntro = divIntros[nameHash % divIntros.length];
    const ageContext = getAgeBracketContext(groupName, nameHash);
    const selectedDivOuttro = divOuttros[(nameHash + 1) % divOuttros.length];

    return `${selectedDivIntro}${leagueStr}${clubStr}these squads showcase the area's premier youth talent ${ageContext}${selectedDivOuttro}`;
}

function buildClubFallbackDescription(groupName, teams) {
    const teamCount = teams.length;
    const leagues = [...new Set(teams.map(t => t.LEAGUE))].filter(l => l && l !== 'Tournament Play Only');
    const seedIndex = groupName.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);

    const intros = [
        `${groupName} is an active youth soccer organization in the Greater Cincinnati area.`,
        `Operating within the Cincinnati region, ${groupName} fields several competitive youth soccer rosters.`,
        `As a local soccer club, ${groupName} provides a platform for player development in Southwestern Ohio.`,
        `Representing the Greater Cincinnati soccer community, ${groupName} continues to develop young talent.`
    ];
    const seasonContexts = [
        `For the current season, they are fielding ${teamCount} competitive team${teamCount !== 1 ? 's' : ''}`,
        `Currently, the program manages ${teamCount} active roster${teamCount !== 1 ? 's' : ''}`,
        `This seasonal year, they have committed ${teamCount} squad${teamCount !== 1 ? 's' : ''} to local competition`,
        `With ${teamCount} team${teamCount !== 1 ? 's' : ''} playing this season, they offer robust opportunities for youth athletes`
    ];
    const outtros = [
        `Review their team directory below to track their progress this seasonal year.`,
        `Explore the club's schedules and standings across their various age groups below.`,
        `Check out the directory provided below to follow their teams throughout the season.`,
        `See the comprehensive list below for their full roster of participating teams.`
    ];

    let leagueStr = '';
    if (leagues.length === 1) {
        const singleLeaguePhrases = [
            ` exclusively in the ${leagues[0]}.`,
            `, focusing their competitive efforts in the ${leagues[0]}.`,
            `, testing their skills entirely within the ${leagues[0]}.`
        ];
        leagueStr = singleLeaguePhrases[seedIndex % singleLeaguePhrases.length];
    } else if (leagues.length > 1) {
        const { joined, last } = splitListForGrammar(leagues);
        const multiLeaguePhrases = [
            ` across regional leagues including ${joined} and ${last}.`,
            `, participating in various platforms such as ${joined} and ${last}.`,
            `, with teams competing in both the ${joined} and ${last}.`
        ];
        leagueStr = multiLeaguePhrases[seedIndex % multiLeaguePhrases.length];
    }

    const selectedIntro = intros[seedIndex % intros.length];
    const selectedSeason = seasonContexts[(seedIndex + 1) % seasonContexts.length];
    const selectedOuttro = outtros[(seedIndex + 2) % outtros.length];
    return `${selectedIntro} ${selectedSeason}${leagueStr} ${selectedOuttro}`;
}

function resolveClubMetadata(groupName, teams) {
    const lowerGroup = groupName.toLowerCase();
    const clubConfig = CLUBS_CONFIG.find(c => c.name.toLowerCase() === lowerGroup);
    let clubAbout = clubConfig && clubConfig.about ? clubConfig.about : null;
    let clubWebsite = null;
    if (clubConfig && clubConfig.website && (clubConfig.confirmed === true || clubConfig.confirmed === undefined)) {
        clubWebsite = clubConfig.website;
    }
    if (!clubAbout) {
        clubAbout = buildClubFallbackDescription(groupName, teams);
    }
    return { clubAbout, clubWebsite };
}

async function generatePages(groups, type) {
    for (const [groupName, teams] of Object.entries(groups)) {
        let slug;
        let description;
        let clubAbout = null;
        let clubWebsite = null;
        let divisionAbout = null;

        if (type === 'age') {
            slug = makeAgeSlug(groupName);
            if (!slug) {
                console.warn(`⚠️ Skipping age page generation for unmapped division label: "${groupName}".`);
                continue;
            }
            description = `View all ${groupName} youth soccer teams, schedules, and standings in the Cincinnati area.`;
            divisionAbout = buildDivisionDescription(groupName, teams);
        } else {
            slug = makeSlug(groupName, 'club-');
            description = `Complete team directory and schedules for ${groupName} in Cincinnati, including league affiliations and tournaments.`;
            ({ clubAbout, clubWebsite } = resolveClubMetadata(groupName, teams));
        }

        const filename = `${slug}.html`;
        const canonicalUrl = `${DOMAIN}/${slug}`;

        const templateData = {
            title: groupName,
            type: type,
            description: description,
            canonicalUrl: canonicalUrl,
            domain: DOMAIN,
            lastUpdated: formattedDate,
            isoDate: isoDate,
            currentSeason: CURRENT_SEASON,
            currentYear: CURRENT_YEAR,
            adsense: ADSENSE_CONFIG,
            assetHashes: ASSET_HASHES,
            teams: teams,
            seasonInfo: null,
            seasonLink: null,
            leagueWebsite: null,
            leagueAbout: null,
            clubAbout: clubAbout,
            clubWebsite: clubWebsite,
            divisionAbout: divisionAbout,
            makeSlug: makeSlug,
            makePagePath: makePagePath,
            makeAgePath: makeAgePath,
            normalizeDivision: normalizeDivision,
            sanitizeExternalUrl: sanitizeExternalUrl,
            escapeHtml: escapeHtml,
            safeJsonLd: safeJsonLd
        };

        const pageHtml = await ejs.renderFile(TEMPLATE_FILE, templateData, { cache: true });
        fs.writeFileSync(`${OUTPUT_DIR}/${filename}`, pageHtml);
        
        sitemapUrls.push(slug);
    }
    console.log(`✅ ${type.toUpperCase()} pages generated.`);
}

async function generateLeaguePages(leagueGroups) {
    for (const [leagueId, data] of Object.entries(leagueGroups)) {
        const leagueName = data.info.name;
        const season = data.info.season || '';
        const seasonLink = data.info.url;
        const websiteLink = data.info.website;
        const aboutText = data.info.about;
        const teams = data.teams;
        const slug = makeSlug(leagueId, 'league-');
        const filename = `${slug}.html`;

        const description = `${season} schedules and team list for ${leagueName}. Found ${teams.length} local teams.`;
        const canonicalUrl = `${DOMAIN}/${slug}`;

        const templateData = {
            title: leagueName,
            type: 'league',
            description: description,
            canonicalUrl: canonicalUrl,
            domain: DOMAIN,
            lastUpdated: formattedDate,
            isoDate: isoDate,
            currentSeason: CURRENT_SEASON,
            currentYear: CURRENT_YEAR,
            adsense: ADSENSE_CONFIG,
            assetHashes: ASSET_HASHES,
            teams: teams,
            seasonName: season,
            seasonDetails: `Listing includes ${teams.length} teams found in our latest scan.`,
            seasonInfo: `${season} Listing includes ${teams.length} teams found in our latest scan.`,
            seasonLink: seasonLink,
            leagueWebsite: websiteLink,
            leagueAbout: aboutText,
            clubAbout: null,
            divisionAbout: null,
            makeSlug: makeSlug,
            makePagePath: makePagePath,
            makeAgePath: makeAgePath,
            normalizeDivision: normalizeDivision,
            sanitizeExternalUrl: sanitizeExternalUrl,
            escapeHtml: escapeHtml,
            safeJsonLd: safeJsonLd
        };

        const pageHtml = await ejs.renderFile(TEMPLATE_FILE, templateData, { cache: true });
        fs.writeFileSync(`${OUTPUT_DIR}/${filename}`, pageHtml);
        
        sitemapUrls.push(slug);
    }
    console.log("✅ LEAGUE pages generated.");
}

function formatTournamentTitle(tournament) {
    const rawName = (tournament.name || '').trim();
    const withSchedules = `${rawName} Schedules`;
    const MAX_PAGE_TITLE_LEN = 38; // 38 + 20 (BRAND) <= 58 chars

    if (withSchedules.length <= MAX_PAGE_TITLE_LEN) {
        return withSchedules;
    }
    if (rawName.length <= MAX_PAGE_TITLE_LEN) {
        return rawName;
    }

    let truncated = rawName.substring(0, MAX_PAGE_TITLE_LEN - 3);
    const lastSpace = truncated.lastIndexOf(' ');
    if (lastSpace > 12) {
        truncated = truncated.substring(0, lastSpace);
    }
    return `${truncated.trim()}...`;
}

async function generateTournamentPages(tournamentsData, tournamentDivisionsMap) {
    const sortedTournaments = [...tournamentsData].sort((a, b) =>
        String(a.startDate || '').localeCompare(String(b.startDate || ''))
    );

    // 1. Generate Hub Page (/tournaments -> dist/tournaments.html)
    const hubSlug = 'tournaments';
    const hubFilename = `${hubSlug}.html`;
    const hubCanonicalUrl = `${DOMAIN}/${hubSlug}`;
    const hubHtml = await ejs.renderFile(TOURNAMENTS_TEMPLATE, {
        title: "Cincinnati Youth Soccer Tournaments",
        description: "Browse competitive youth soccer tournaments across Greater Cincinnati. Explore division flights, participating local teams, and official schedule links.",
        canonicalUrl: hubCanonicalUrl,
        type: 'tournaments',
        ogImage: `${DOMAIN}/assets/hub-tournaments-og.jpg`,
        ogImageAlt: "Cincinnati Youth Soccer Tournaments Hub",
        domain: DOMAIN,
        lastUpdated: formattedDate,
        isoDate: isoDate,
        currentSeason: CURRENT_SEASON,
        currentYear: CURRENT_YEAR,
        adsense: ADSENSE_CONFIG,
        assetHashes: ASSET_HASHES,
        tournamentsData: sortedTournaments,
        makeSlug: makeSlug,
        makePagePath: makePagePath,
        makeAgePath: makeAgePath,
        parseVenueAddress: parseVenueAddress,
        isPastTournament: isPastTournament,
        sanitizeExternalUrl: sanitizeExternalUrl,
        safeJsonLd: safeJsonLd
    }, { cache: true });
    fs.writeFileSync(`${OUTPUT_DIR}/${hubFilename}`, hubHtml);
    sitemapUrls.push(hubSlug);

    const emptyTournamentSlugs = [];

    // 2. Generate Individual Tournament Event Pages (/tournament-[id] -> dist/tournament-[id].html)
    for (const t of sortedTournaments) {
        const slug = `tournament-${t.id}`;
        const filename = `${slug}.html`;
        const canonicalUrl = `${DOMAIN}/${slug}`;
        const divisionsList = tournamentDivisionsMap[t.id] || [];
        const isEmptyTournament = divisionsList.length === 0;
        if (isEmptyTournament) {
            emptyTournamentSlugs.push(slug);
        }
        const pageTitle = formatTournamentTitle(t);
        const hostStr = t.hostClub ? `Hosted by ${t.hostClub}. ` : '';
        const description = `Schedules, participating teams, and division brackets for ${t.name} (${t.dates}) in Greater Cincinnati. ${hostStr}Track local team flights on cincinnati.soccer.`;

        const pageHtml = await ejs.renderFile(TOURNAMENT_TEMPLATE, {
            title: pageTitle,
            description: description,
            canonicalUrl: canonicalUrl,
            type: 'tournament',
            noAds: isEmptyTournament,
            ogImage: `${DOMAIN}/assets/hub-tournaments-og.jpg`,
            ogImageAlt: `${t.name} - Cincinnati Youth Soccer Tournament`,
            domain: DOMAIN,
            lastUpdated: formattedDate,
            isoDate: isoDate,
            currentSeason: CURRENT_SEASON,
            currentYear: CURRENT_YEAR,
            adsense: ADSENSE_CONFIG,
            assetHashes: ASSET_HASHES,
            tournament: t,
            divisionsList: divisionsList,
            makeSlug: makeSlug,
            makePagePath: makePagePath,
            makeAgePath: makeAgePath,
            normalizeDivision: normalizeDivision,
            formatDivisionLabel: formatDivisionLabel,
            parseVenueAddress: parseVenueAddress,
            isPastTournament: isPastTournament,
            sanitizeExternalUrl: sanitizeExternalUrl,
            escapeHtml: escapeHtml,
            safeJsonLd: safeJsonLd
        }, { cache: true });

        fs.writeFileSync(`${OUTPUT_DIR}/${filename}`, pageHtml);
        sitemapUrls.push(slug);
    }

    console.log("✅ TOURNAMENT pages generated.");
    return emptyTournamentSlugs;
}

function formatLeagueSummary(leaguesData) {
    const ids = leaguesData.map(l => l.info.id).filter(Boolean);
    if (ids.length === 0) return 'local leagues';
    if (ids.length === 1) return ids[0];
    if (ids.length === 2) return `${ids[0]} and ${ids[1]}`;
    return `${ids.slice(0, -1).join(', ')}, and ${ids[ids.length - 1]}`;
}

async function generateHomepage(ageGroups, clubGroups, leagueGroups, teamGroups, tournamentsData) {
    console.log("🏠 Building Homepage, Directory Hubs & Search Index...");
    const homeTemplatePath = HOMEPAGE_TEMPLATE;

    // AGE Links
    const keys = Object.keys(ageGroups);
    const boysGroups = keys.filter(k => k.includes('Boys')).sort(sortAgeGroups);
    const girlsGroups = keys.filter(k => k.includes('Girls')).sort(sortAgeGroups);
    const ageGroupCount = boysGroups.length + girlsGroups.length;

    // CLUB Links & Team Counts
    const clubsGroups = Object.keys(clubGroups).sort((a, b) => a.localeCompare(b));
    const clubCounts = {};
    clubsGroups.forEach(c => {
        clubCounts[c] = clubGroups[c].length;
    });

    // LEAGUE Links
    const leaguesData = Object.values(leagueGroups);
    const activeLeagueSummary = formatLeagueSummary(leaguesData);

    // TOURNAMENT Links (chronological)
    const sortedTournaments = [...tournamentsData].sort((a, b) =>
        String(a.startDate || '').localeCompare(String(b.startDate || ''))
    );

    // TEAM Links
    const teams = Object.values(teamGroups).map(g => g.displayName).sort((a, b) => a.localeCompare(b));

    const finalHtml = await ejs.renderFile(homeTemplatePath, {
        title: "Cincinnati Youth Soccer Directory",
        description: "The centralized directory for Cincinnati youth soccer schedules, standings, and tournaments. Track CPL, BPYSL, OSSL, and youth tournament teams in one place.",
        canonicalUrl: `${DOMAIN}/`,
        type: "website",
        boysGroups: boysGroups,
        girlsGroups: girlsGroups,
        ageGroupCount: ageGroupCount,
        clubsGroups: clubsGroups,
        clubCounts: clubCounts,
        leaguesData: leaguesData,
        activeLeagueSummary: activeLeagueSummary,
        tournamentsData: sortedTournaments,
        teams: teams,
        makeSlug: makeSlug,
        makePagePath: makePagePath,
        makeAgePath: makeAgePath,
        lastUpdated: formattedDate,
        isoDate: isoDate,
        currentSeason: CURRENT_SEASON,
        currentYear: CURRENT_YEAR,
        adsense: ADSENSE_CONFIG,
        assetHashes: ASSET_HASHES,
        domain: DOMAIN,
        sanitizeExternalUrl: sanitizeExternalUrl,
        safeJsonLd: safeJsonLd
    }, { cache: true });

    fs.writeFileSync(`${OUTPUT_DIR}/index.html`, finalHtml);
    console.log("✅ Homepage updated!");

    // === GENERATE DIRECTORY PAGES & SEARCH INDEX ===
    const clubsPath = path.join(__dirname, 'clubs_template.ejs');
    const clubsHtml = await ejs.renderFile(clubsPath, { 
        title: "Cincinnati Soccer Clubs",
        description: "Explore all youth soccer clubs in the Greater Cincinnati area, including team counts and league affiliations.",
        canonicalUrl: `${DOMAIN}/clubs`,
        type: "clubs",
        clubsGroups, clubCounts, adsense: ADSENSE_CONFIG, assetHashes: ASSET_HASHES, makeSlug, makePagePath, makeAgePath, lastUpdated: formattedDate, isoDate, currentSeason: CURRENT_SEASON, currentYear: CURRENT_YEAR, domain: DOMAIN,
        sanitizeExternalUrl, safeJsonLd
    }, { cache: true });
    fs.writeFileSync(`${OUTPUT_DIR}/clubs.html`, clubsHtml);

    const agesPath = path.join(__dirname, 'ages_template.ejs');
    const agesHtml = await ejs.renderFile(agesPath, { 
        title: "Cincinnati Soccer Divisions",
        description: "Browse youth soccer divisions by age group and gender across Cincinnati.",
        canonicalUrl: `${DOMAIN}/ages`,
        type: "ages",
        boysGroups, girlsGroups, adsense: ADSENSE_CONFIG, assetHashes: ASSET_HASHES, makeSlug, makePagePath, makeAgePath, lastUpdated: formattedDate, isoDate, currentSeason: CURRENT_SEASON, currentYear: CURRENT_YEAR, domain: DOMAIN,
        sanitizeExternalUrl, safeJsonLd
    }, { cache: true });
    fs.writeFileSync(`${OUTPUT_DIR}/ages.html`, agesHtml);

    const leaguesPath = path.join(__dirname, 'leagues_template.ejs');
    const leaguesHtml = await ejs.renderFile(leaguesPath, { 
        title: "Cincinnati Soccer Leagues",
        description: "Discover local and regional youth soccer leagues operating in Greater Cincinnati, including CPL, BPYSL, and OSSL.",
        canonicalUrl: `${DOMAIN}/leagues`,
        type: "leagues",
        leaguesData, adsense: ADSENSE_CONFIG, assetHashes: ASSET_HASHES, makeSlug, makePagePath, makeAgePath, lastUpdated: formattedDate, isoDate, currentSeason: CURRENT_SEASON, currentYear: CURRENT_YEAR, domain: DOMAIN,
        sanitizeExternalUrl, safeJsonLd
    }, { cache: true });
    fs.writeFileSync(`${OUTPUT_DIR}/leagues.html`, leaguesHtml);

    console.log("✅ Directory Pages updated!");

    // Build Search Index JSON
    let searchIndex = [];
    
    // Add Clubs
    clubsGroups.forEach(c => {
        const count = clubCounts[c] || 0;
        searchIndex.push({
            name: c,
            type: 'club',
            url: makePagePath(c, 'club-'),
            meta: `${count} team${count === 1 ? '' : 's'}`
        });
    });
    
    // Add Leagues
    leaguesData.forEach(l => {
        const parts = [];
        if (l.info.season) parts.push(l.info.season);
        if (Array.isArray(l.teams)) parts.push(`${l.teams.length} teams`);
        searchIndex.push({
            name: l.info.name,
            type: 'league',
            url: makePagePath(l.info.id, 'league-'),
            meta: parts.join(' • ')
        });
    });

    // Add Tournaments
    sortedTournaments.forEach(t => searchIndex.push({
        name: t.name,
        type: 'tournament',
        url: `/tournament-${t.id}`,
        meta: t.dates || ''
    }));
    
    // Add Divisions
    [...boysGroups, ...girlsGroups].forEach(g => {
        const agePath = makeAgePath(g);
        if (agePath) {
            const count = Array.isArray(ageGroups[g]) ? ageGroups[g].length : 0;
            searchIndex.push({
                name: g,
                type: 'division',
                url: agePath,
                meta: `${count} team${count === 1 ? '' : 's'}`
            });
        }
    });
    
    // Add Teams
    Object.values(teamGroups).forEach((group) => {
        const teamName = group.displayName;
        const clubName = group.rows[0] && group.rows[0].CLUB ? group.rows[0].CLUB : '';
        const divs = [...new Set(group.rows.map(r => r.DIVISION).filter(Boolean))];
        const leagues = [...new Set(group.rows.map(r => r.LEAGUE).filter(l => l && l !== 'Tournament Play Only'))];
        const metaParts = [];
        if (clubName && clubName !== 'Independent') metaParts.push(clubName);
        if (divs.length > 0) metaParts.push(divs[0]);
        if (leagues.length > 0) metaParts.push(leagues.join('/'));
        searchIndex.push({
            name: teamName,
            type: 'team',
            url: `/team-${group.slug}`,
            club: clubName,
            meta: metaParts.join(' • ')
        });
    });

    fs.writeFileSync(`${OUTPUT_DIR}/search-index.json`, JSON.stringify(searchIndex));
    
    console.log(`✅ Search index created with ${searchIndex.length} entries.`);
}

async function generateNotFoundPage() {
    const html = await ejs.renderFile(NOT_FOUND_TEMPLATE, {
        title: 'Page Not Found',
        description: 'The requested page could not be found on cincinnati.soccer.',
        canonicalUrl: `${DOMAIN}/404`,
        type: 'notfound',
        noAds: true,
        domain: DOMAIN,
        lastUpdated: formattedDate,
        isoDate: isoDate,
        currentSeason: CURRENT_SEASON,
        currentYear: CURRENT_YEAR,
        assetHashes: ASSET_HASHES,
        makeSlug: makeSlug,
        makePagePath: makePagePath,
        makeAgePath: makeAgePath,
        sanitizeExternalUrl: sanitizeExternalUrl,
        safeJsonLd: safeJsonLd
    }, { cache: true });
    fs.writeFileSync(`${OUTPUT_DIR}/404.html`, html);
    console.log("✅ 404.html generated.");
}

function getPriorityAndFreq(url) {
    if (url === '' || url === 'index') return { priority: '1.0', freq: 'daily' };
    if (['clubs', 'ages', 'leagues', 'tournaments'].includes(url)) return { priority: '0.9', freq: 'daily' };
    if (url.startsWith('club-') || url.startsWith('league-') || url.startsWith('tournament-')) return { priority: '0.8', freq: 'weekly' };
    if (url.startsWith('boys-') || url.startsWith('girls-')) return { priority: '0.7', freq: 'weekly' };
    return { priority: '0.6', freq: 'weekly' };
}

// === SITEMAP GENERATOR ===
function generateSitemap() {
    console.log("🗺️ Generating Sitemap...");

    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const today = `${year}-${month}-${day}`;

    // Ensure core pages are included
    const corePages = ['', 'clubs', 'ages', 'leagues', 'tournaments'];
    corePages.reverse().forEach(p => {
        if (!sitemapUrls.includes(p)) {
            sitemapUrls.unshift(p);
        }
    });

    const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map(url => {
    const loc = url ? `${DOMAIN}/${url}` : `${DOMAIN}/`;
    const { priority, freq } = getPriorityAndFreq(url);
    return `    <url>
        <loc>${loc}</loc>
        <lastmod>${today}</lastmod>
        <changefreq>${freq}</changefreq>
        <priority>${priority}</priority>
    </url>`;
}).join('\n')}
</urlset>`;

    fs.writeFileSync(`${OUTPUT_DIR}/sitemap.xml`, xmlContent);
    console.log(`✅ Sitemap created with ${sitemapUrls.length} links (Date: ${today}).`);
}

// === ROBOTS.TXT GENERATOR ===
function generateRobotsTxt() {
    console.log("🤖 Generating Robots.txt...");
    const content = `User-agent: *
Allow: /
Disallow: /cookie-policy
Disallow: /privacy-policy

Sitemap: ${DOMAIN}/sitemap.xml
`;
    fs.writeFileSync(`${OUTPUT_DIR}/robots.txt`, content);
    console.log("✅ Robots.txt created.");
}

// Build per-route CSP strings; strict ad-free routes omit AdSense & unsafe-inline scripts while keeping Cloudflare Web Analytics.
function buildCsp({ allowAdSenseScripts, allowInlineStyle }) {
    const scriptSrc = allowAdSenseScripts
        ? "script-src 'self' 'unsafe-inline' https://pagead2.googlesyndication.com https://static.cloudflareinsights.com https://fundingchoicesmessages.google.com https://*.adtrafficquality.google"
        : "script-src 'self' https://static.cloudflareinsights.com";
    const connectSrc = allowAdSenseScripts
        ? "connect-src 'self' https://*.googlesyndication.com https://*.doubleclick.net https://*.gstatic.com https://cloudflareinsights.com https://fundingchoicesmessages.google.com https://*.adtrafficquality.google"
        : "connect-src 'self' https://cloudflareinsights.com";
    const frameSrc = allowAdSenseScripts
        ? "frame-src 'self' https://*.googlesyndication.com https://*.doubleclick.net https://www.google.com https://fundingchoicesmessages.google.com https://*.adtrafficquality.google"
        : "frame-src 'none'";
    const imgSrc = allowAdSenseScripts
        ? "img-src 'self' data: https://*.googlesyndication.com https://*.doubleclick.net https://*.gstatic.com https://www.google.com https://*.adtrafficquality.google"
        : "img-src 'self' data:";
    const styleSrc = allowInlineStyle ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'";

    return [
        "default-src 'self'",
        scriptSrc,
        connectSrc,
        frameSrc,
        imgSrc,
        styleSrc,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self'"
    ].join('; ') + ';';
}

// === CLOUDFLARE HEADERS GENERATOR ===
// Ad-free extensionless routes use `! Content-Security-Policy` to detach inherited `/*` headers before applying strict CSP.
// `legalCsp` allows inline styles for third-party Termly HTML; `strictNoAdsCsp` enforces `style-src 'self'`.
function generateHeaders(emptyTournamentSlugs = []) {
    console.log("🛡️ Generating Cloudflare _headers...");
    const contentCsp = buildCsp({ allowAdSenseScripts: true, allowInlineStyle: true });
    const strictNoAdsCsp = buildCsp({ allowAdSenseScripts: false, allowInlineStyle: false });
    const legalCsp = buildCsp({ allowAdSenseScripts: false, allowInlineStyle: true });

    const emptyTournamentRules = emptyTournamentSlugs
        .map(slug => `/${slug}\n  ! Content-Security-Policy\n  Content-Security-Policy: ${strictNoAdsCsp}`)
        .join('\n\n');

    const content = `/*
  Content-Security-Policy: ${contentCsp}
  X-Frame-Options: SAMEORIGIN
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
  Cross-Origin-Opener-Policy: same-origin-allow-popups

/404
  ! Content-Security-Policy
  Content-Security-Policy: ${strictNoAdsCsp}

/privacy-policy
  ! Content-Security-Policy
  Content-Security-Policy: ${legalCsp}

/cookie-policy
  ! Content-Security-Policy
  Content-Security-Policy: ${legalCsp}${emptyTournamentRules ? `\n\n${emptyTournamentRules}` : ''}

/assets/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
`;
    fs.writeFileSync(`${OUTPUT_DIR}/_headers`, content);
    console.log("✅ _headers created.");
}

// === CLOUDFLARE REDIRECTS GENERATOR ===
// Emits 301 pairs (extensionless + `.html`) for historical double/trailing-hyphen slugs and merged team alternateNames.
// Unchanged `.html` -> extensionless redirects are handled automatically by Cloudflare Pages Pretty URLs.
function generateRedirects(teamGroups = {}, clubGroups = {}) {
    console.log("🔀 Generating Cloudflare _redirects...");
    const legacyRules = [];
    const seenLegacy = new Set();
    const addLegacyPair = (legacySlug, targetSlug) => {
        if (!legacySlug || legacySlug === targetSlug || seenLegacy.has(legacySlug)) return;
        seenLegacy.add(legacySlug);
        legacyRules.push(`/${legacySlug} /${targetSlug} 301`);
        legacyRules.push(`/${legacySlug}.html /${targetSlug} 301`);
    };

    Object.values(teamGroups).forEach((group) => {
        const targetSlug = `team-${group.slug}`;
        for (const variantName of group.alternateNames) {
            addLegacyPair(makeLegacySlug(variantName, 'team-'), targetSlug);
        }
    });

    Object.keys(clubGroups).forEach((clubName) => {
        addLegacyPair(makeLegacySlug(clubName, 'club-'), makeSlug(clubName, 'club-'));
    });

    legacyRules.sort((a, b) => a.localeCompare(b));
    fs.writeFileSync(`${OUTPUT_DIR}/_redirects`, `${legacyRules.join('\n')}${legacyRules.length ? '\n' : ''}`);
    console.log(`✅ _redirects created (${legacyRules.length} legacy slug 301 redirects).`);
}

if (require.main === module) {
    buildSite().catch((err) => {
        console.error(err);
        process.exitCode = 1;
    });
}

module.exports = {
    formatTeamTitle,
    formatTournamentTitle,
    formatLeagueSummary,
    buildCsp,
    hashAsset,
    buildDivisionDescription,
    buildClubFallbackDescription,
    buildSite
};