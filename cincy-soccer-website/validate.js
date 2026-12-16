/**
 * Pre-build data integrity and configuration validator (`npm --prefix cincy-soccer-website test`).
 * Verifies `data/config.js` (season & AdSense slots), `leagues.js`, `tournaments.js`, `clubs.json`
 * (including club slug collisions), and CSV integrity for `scraped_divisions.csv`, `clean_teams.csv`,
 * and `clean_tournament_teams.csv`.
 */
const fs = require('fs');
const path = require('path');
const csv = require('csv-parser');
const { makeSlug } = require('./urlHelpers');

const DATA_DIR = path.join(__dirname, '../data');
const CLEAN_TEAMS_PATH = path.join(DATA_DIR, 'clean_teams.csv');
const CLEAN_TOURNAMENT_TEAMS_PATH = path.join(DATA_DIR, 'clean_tournament_teams.csv');
const SCRAPED_DIVISIONS_PATH = path.join(DATA_DIR, 'scraped_divisions.csv');
const ALL_TEAMS_PATH = path.join(DATA_DIR, 'all_teams.csv');
const CONFIG_PATH = path.join(DATA_DIR, 'config.js');
const LEAGUES_PATH = path.join(DATA_DIR, 'leagues.js');
const TOURNAMENTS_PATH = path.join(DATA_DIR, 'tournaments.js');
const CLUBS_PATH = path.join(DATA_DIR, 'clubs.json');

let errors = [];
let warnings = [];

function logError(msg) {
    errors.push(`❌ ${msg}`);
    console.error(`❌ ERROR: ${msg}`);
}

function logWarning(msg) {
    warnings.push(`⚠️ ${msg}`);
    console.warn(`⚠️ WARNING: ${msg}`);
}

async function validateFileExistence() {
    console.log("🔍 Checking required data files...");
    const requiredFiles = [
        CLEAN_TEAMS_PATH,
        SCRAPED_DIVISIONS_PATH,
        ALL_TEAMS_PATH,
        CONFIG_PATH,
        LEAGUES_PATH,
        TOURNAMENTS_PATH,
        CLUBS_PATH
    ];

    for (const filePath of requiredFiles) {
        if (!fs.existsSync(filePath)) {
            logError(`Required file missing: ${path.relative(process.cwd(), filePath)}`);
        } else {
            const stats = fs.statSync(filePath);
            if (stats.size === 0) {
                logError(`File is empty (0 bytes): ${path.relative(process.cwd(), filePath)}`);
            }
        }
    }
}

function validateConfigAndTournaments() {
    console.log("🔍 Validating config.js and tournaments.js configurations...");
    const validTournamentIds = new Set();

    try {
        const config = require(CONFIG_PATH);
        if (!config || typeof config.currentSeason !== 'string' || config.currentSeason.trim() === '') {
            logError("config.js must export a non-empty currentSeason string.");
        }
        const ads = config && config.adsense;
        if (!ads || typeof ads.client !== 'string' || !/^ca-pub-\d+$/.test(ads.client.trim())) {
            logError("config.js adsense.client must be a valid ca-pub-<digits> string.");
        }
        const slots = ads && ads.slots;
        const requiredSlots = ['homeFooter', 'teamPrimary', 'listMid', 'listFooter'];
        requiredSlots.forEach((slotKey) => {
            if (!slots || typeof slots[slotKey] !== 'string' || !/^\d+$/.test(slots[slotKey].trim())) {
                logError(`config.js adsense.slots.${slotKey} must be a numeric slot ID string.`);
            }
        });
    } catch (e) {
        logError(`Failed to load config.js: ${e.message}`);
    }

    try {
        const tournaments = require(TOURNAMENTS_PATH);
        if (!Array.isArray(tournaments) || tournaments.length === 0) {
            logError("tournaments.js must export a non-empty array.");
        } else {
            tournaments.forEach((t, idx) => {
                if (!t.id || !t.name || !t.dates || !t.platform) {
                    logError(`Tournament at index ${idx} missing required properties (id, name, dates, platform).`);
                } else {
                    if (t.url && t.url !== 'TBD' && !/^https?:\/\//i.test(t.url)) {
                        logError(`Tournament "${t.id}" has invalid url: "${t.url}"`);
                    }
                    if (t.website && !/^https?:\/\//i.test(t.website)) {
                        logError(`Tournament "${t.id}" has invalid website: "${t.website}"`);
                    }
                    validTournamentIds.add(t.id);
                }
            });
            console.log(`   Found ${tournaments.length} defined tournaments.`);
        }
    } catch (e) {
        logError(`Failed to load tournaments.js: ${e.message}`);
    }

    return validTournamentIds;
}

function validateLeaguesAndClubs() {
    console.log("🔍 Validating leagues.js and clubs.json configurations...");
    const validLeagueIds = new Set();
    const clubsSet = new Set();
    try {
        const leagues = require(LEAGUES_PATH);
        if (!Array.isArray(leagues) || leagues.length === 0) {
            logError("leagues.js must export a non-empty array.");
        } else {
            leagues.forEach((l, idx) => {
                if (!l.id || !l.name || !l.url) {
                    logError(`League at index ${idx} missing required properties (id, name, url).`);
                } else {
                    validLeagueIds.add(l.id);
                }
            });
            console.log(`   Found ${leagues.length} defined leagues: [${Array.from(validLeagueIds).join(', ')}]`);
        }
    } catch (e) {
        logError(`Failed to load leagues.js: ${e.message}`);
    }

    try {
        const clubs = JSON.parse(fs.readFileSync(CLUBS_PATH, 'utf8'));
        if (!Array.isArray(clubs) || clubs.length === 0) {
            logError("clubs.json must be a non-empty JSON array.");
        } else {
            clubs.forEach((entry, idx) => {
                if (!entry || typeof entry.name !== 'string' || entry.name.trim() === '') {
                    logError(`clubs.json entry at index ${idx} missing non-empty name.`);
                } else {
                    clubsSet.add(entry.name.trim().toLowerCase());
                    if (entry.website && !/^https?:\/\//i.test(entry.website)) {
                        logError(`clubs.json entry "${entry.name}" has non-HTTP(S) website: "${entry.website}"`);
                    }
                }
            });
            console.log(`   Found ${clubs.length} defined clubs in clubs.json.`);
        }
    } catch (e) {
        logError(`Failed to load clubs.json: ${e.message}`);
    }

    return { validLeagueIds, clubsSet };
}

function parseCsv(filePath) {
    return new Promise((resolve, reject) => {
        const rows = [];
        let fileHeaders = [];
        const stream = fs.createReadStream(filePath);
        const parser = csv();

        stream.on('error', reject);
        parser.on('error', reject);
        parser
            .on('headers', (headers) => {
                fileHeaders = headers;
            })
            .on('data', (data) => rows.push(data))
            .on('end', () => resolve({ headers: fileHeaders, rows }));

        stream.pipe(parser);
    });
}

async function validateCleanTeams(validLeagueIds, clubsSet = new Set()) {
    console.log("🔍 Validating clean_teams.csv integrity...");
    if (!fs.existsSync(CLEAN_TEAMS_PATH)) return;

    try {
        const { headers, rows } = await parseCsv(CLEAN_TEAMS_PATH);
        const requiredHeaders = ['LEAGUE', 'DIVISION', 'TEAM_NAME', 'SCHEDULE_LINK', 'CLUB'];
        
        for (const reqH of requiredHeaders) {
            if (!headers.includes(reqH)) {
                logError(`clean_teams.csv missing header: ${reqH}`);
            }
        }

        if (rows.length === 0) {
            logError("clean_teams.csv contains 0 data rows!");
            return;
        }

        if (rows.length < 50) {
            logWarning(`clean_teams.csv has fewer than 50 teams (${rows.length} found). Scrape may be incomplete.`);
        }

        const seenSignatures = new Set();
        const teamSlugMap = new Map();
        const clubSlugMap = new Map();
        const activeClubs = new Set();
        let invalidUrls = 0;
        let emptyFields = 0;
        let unknownLeagues = 0;

        rows.forEach((row, idx) => {
            const lineNum = idx + 2;

            for (const field of requiredHeaders) {
                if (!row[field] || row[field].trim() === '') {
                    emptyFields++;
                    if (emptyFields <= 5) {
                        logError(`Line ${lineNum}: Missing value for '${field}'`);
                    }
                }
            }

            if (row.TEAM_NAME && (row.TEAM_NAME.toLowerCase() === 'undefined' || row.TEAM_NAME.toLowerCase() === 'null')) {
                logError(`Line ${lineNum}: Invalid placeholder team name: "${row.TEAM_NAME}"`);
            }

            if (row.TEAM_NAME) {
                const tSlug = makeSlug(row.TEAM_NAME);
                const prev = teamSlugMap.get(tSlug);
                if (prev && prev !== row.TEAM_NAME) {
                    logWarning(`Team slug collision "${tSlug}": "${prev}" and "${row.TEAM_NAME}"`);
                } else {
                    teamSlugMap.set(tSlug, row.TEAM_NAME);
                }
            }

            if (row.CLUB && row.CLUB !== 'Independent') {
                activeClubs.add(row.CLUB);
                const cSlug = makeSlug(row.CLUB);
                const prevClub = clubSlugMap.get(cSlug);
                if (prevClub && prevClub !== row.CLUB) {
                    logError(`Club slug collision "${cSlug}": "${prevClub}" and "${row.CLUB}"`);
                } else {
                    clubSlugMap.set(cSlug, row.CLUB);
                }
            }

            if (row.SCHEDULE_LINK && !row.SCHEDULE_LINK.startsWith('http://') && !row.SCHEDULE_LINK.startsWith('https://')) {
                invalidUrls++;
                if (invalidUrls <= 5) {
                    logWarning(`Line ${lineNum}: Schedule link lacks standard HTTP/HTTPS protocol: "${row.SCHEDULE_LINK}"`);
                }
            }

            if (row.LEAGUE && row.LEAGUE !== 'Tournament Play Only' && validLeagueIds.size > 0 && !validLeagueIds.has(row.LEAGUE)) {
                unknownLeagues++;
                if (unknownLeagues <= 5) {
                    logWarning(`Line ${lineNum}: League '${row.LEAGUE}' not listed in leagues.js`);
                }
            }

            const signature = `${row.LEAGUE}|${row.DIVISION}|${row.TEAM_NAME}`;
            if (seenSignatures.has(signature)) {
                logWarning(`Line ${lineNum}: Duplicate team entry detected: "${row.TEAM_NAME}" in division "${row.DIVISION}"`);
            } else {
                seenSignatures.add(signature);
            }
        });

        console.log(`   Verified ${rows.length} clean team records.`);
        const missingClubProfiles = [...activeClubs].filter((club) => !clubsSet.has(club.toLowerCase()));
        if (missingClubProfiles.length > 0) {
            logWarning(`${missingClubProfiles.length} active club(s) in clean_teams.csv do not have curated entries in clubs.json (using fallback descriptions).`);
        }
        if (emptyFields > 5) logError(`Total lines with empty fields: ${emptyFields}`);
        if (invalidUrls > 5) logWarning(`Total lines with invalid URLs: ${invalidUrls}`);
        if (unknownLeagues > 5) logWarning(`Total lines with unlisted leagues: ${unknownLeagues}`);

    } catch (e) {
        logError(`Failed to parse clean_teams.csv: ${e.message}`);
    }
}

async function validateScrapedDivisions() {
    console.log("🔍 Validating scraped_divisions.csv...");
    if (!fs.existsSync(SCRAPED_DIVISIONS_PATH)) return;

    try {
        const { headers, rows } = await parseCsv(SCRAPED_DIVISIONS_PATH);
        const requiredHeaders = ['LEAGUE', 'DIVISION_NAME', 'LINK_URL'];

        for (const reqH of requiredHeaders) {
            if (!headers.includes(reqH)) {
                logError(`scraped_divisions.csv missing header: ${reqH}`);
            }
        }

        if (rows.length === 0) {
            logError("scraped_divisions.csv contains 0 data rows!");
        } else {
            console.log(`   Verified ${rows.length} division entries.`);
        }
    } catch (e) {
        logError(`Failed to parse scraped_divisions.csv: ${e.message}`);
    }
}

async function validateTournamentTeams(validTournamentIds) {
    console.log("🔍 Validating clean_tournament_teams.csv...");
    if (!fs.existsSync(CLEAN_TOURNAMENT_TEAMS_PATH)) {
        logWarning("clean_tournament_teams.csv not found; skipping tournament CSV validation.");
        return;
    }

    try {
        const { headers, rows } = await parseCsv(CLEAN_TOURNAMENT_TEAMS_PATH);
        const requiredHeaders = ['TOURNAMENT', 'DIVISION', 'TEAM_NAME', 'SCHEDULE_LINK', 'PLATFORM'];
        for (const reqH of requiredHeaders) {
            if (!headers.includes(reqH)) {
                logError(`clean_tournament_teams.csv missing header: ${reqH}`);
            }
        }
        rows.forEach((row, idx) => {
            const lineNum = idx + 2;
            if (!row.TEAM_NAME || row.TEAM_NAME.trim() === '') {
                logError(`clean_tournament_teams.csv line ${lineNum}: Missing TEAM_NAME`);
            }
            if (row.SCHEDULE_LINK && !/^https?:\/\//i.test(row.SCHEDULE_LINK.trim())) {
                logWarning(`clean_tournament_teams.csv line ${lineNum}: Schedule link lacks HTTP/HTTPS protocol: "${row.SCHEDULE_LINK}"`);
            }
            if (row.TOURNAMENT && validTournamentIds.size > 0 && !validTournamentIds.has(row.TOURNAMENT)) {
                logWarning(`clean_tournament_teams.csv line ${lineNum}: unknown tournament "${row.TOURNAMENT}"`);
            }
        });
        console.log(`   Verified ${rows.length} tournament team entries.`);
    } catch (e) {
        logError(`Failed to parse clean_tournament_teams.csv: ${e.message}`);
    }
}

async function runValidation() {
    console.log("--------------------------------------------------");
    console.log("🧪 Cincinnati Soccer Data Validation Suite");
    console.log("--------------------------------------------------");

    await validateFileExistence();
    const validTournamentIds = validateConfigAndTournaments();
    const { validLeagueIds, clubsSet } = validateLeaguesAndClubs();
    await validateScrapedDivisions();
    await validateCleanTeams(validLeagueIds, clubsSet);
    await validateTournamentTeams(validTournamentIds);

    console.log("--------------------------------------------------");
    if (errors.length > 0) {
        console.error(`💥 Validation FAILED with ${errors.length} error(s) and ${warnings.length} warning(s).`);
        process.exit(1);
    } else {
        console.log(`✅ Validation PASSED with 0 errors and ${warnings.length} warning(s).`);
        process.exit(0);
    }
}

runValidation().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
