/**
 * Tournament Pipeline Step 3: Standardizes `data/all_tournament_teams.csv` into `data/clean_tournament_teams.csv`
 * and syncs `'Tournament Play Only'` local-club entries into `data/clean_teams.csv`.
 * Inputs: `all_tournament_teams.csv`, `clean_teams.csv`, `ai_team_mappings.json`, `club_mappings.json`.
 */
const fs = require('fs');
const path = require('path');
const { buildCanonicalLookup } = require('./clubNormalizer');
const { buildClubAliasesMap, getCanonicalTeamName, getNormalizedTeamKey } = require('../data/teamCanonicalizer');
const {
    readCsvFile,
    sanitizeTeamName,
    buildSortedAliasMatchers,
    writeCsvAtomic
} = require('./pipelineSafety');

const INPUT_FILE = path.join(__dirname, '../data/all_tournament_teams.csv');
const OUTPUT_FILE = path.join(__dirname, '../data/clean_tournament_teams.csv');
const MASTER_TEAMS_FILE = path.join(__dirname, '../data/clean_teams.csv');
const CLUBS_JSON_FILE = path.join(__dirname, '../data/clubs.json');

function makeTeamSlug(name) {
    if (!name) return '';
    return name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

// 1. Load Clubs & Mappings (fail loudly on corrupt JSON rather than silently wiping local club status)
const CLUB_MAPPINGS_FILE = path.join(__dirname, 'club_mappings.json');
const CLUB_MAPPINGS = fs.existsSync(CLUB_MAPPINGS_FILE)
    ? JSON.parse(fs.readFileSync(CLUB_MAPPINGS_FILE, 'utf-8'))
    : {};

const AI_MAPPINGS_FILE = path.join(__dirname, '../data/ai_team_mappings.json');
const aiMappings = fs.existsSync(AI_MAPPINGS_FILE)
    ? JSON.parse(fs.readFileSync(AI_MAPPINGS_FILE, 'utf-8'))
    : {};

const verifiedClubs = fs.existsSync(CLUBS_JSON_FILE)
    ? JSON.parse(fs.readFileSync(CLUBS_JSON_FILE, 'utf-8'))
    : [];
const verifiedClubSet = new Set(verifiedClubs.map(c => c.name.toLowerCase().trim()));

// 2. Build Canonical Lookup Engine & Aliases Map
const discoveredClubs = new Set();
Object.keys(CLUB_MAPPINGS).forEach(c => discoveredClubs.add(c));
verifiedClubs.forEach(c => discoveredClubs.add(c.name));
Object.values(aiMappings).forEach(m => {
    if (m.clubName && m.clubName !== 'Independent') {
        discoveredClubs.add(m.clubName);
    }
});

const canonicalEngine = buildCanonicalLookup(Array.from(discoveredClubs), CLUB_MAPPINGS);
const clubAliasesMap = buildClubAliasesMap(CLUB_MAPPINGS);
const sortedAliases = buildSortedAliasMatchers(CLUB_MAPPINGS);

const { parseTournamentArgs } = require('./tournamentFilter.js');

async function cleanTournamentTeams() {
    const { isList } = parseTournamentArgs();
    if (isList) return;

    console.log("=======================================================");
    console.log("🧼 Tournament Refinery starting...");
    console.log("=======================================================");

    if (!fs.existsSync(INPUT_FILE)) {
        console.log("ℹ️ No all_tournament_teams.csv found. Writing empty clean_tournament_teams.csv.");
        await writeCsvAtomic(
            OUTPUT_FILE,
            [
                { id: 'TOURNAMENT', title: 'TOURNAMENT' },
                { id: 'DIVISION', title: 'DIVISION' },
                { id: 'TEAM_NAME', title: 'TEAM_NAME' },
                { id: 'CLUB', title: 'CLUB' },
                { id: 'IS_LOCAL_CLUB', title: 'IS_LOCAL_CLUB' },
                { id: 'STATE', title: 'STATE' },
                { id: 'SCHEDULE_LINK', title: 'SCHEDULE_LINK' },
                { id: 'PLATFORM', title: 'PLATFORM' }
            ],
            [],
            { allowEmpty: true }
        );
        return;
    }

    const cleanRecords = [];
    const seenSignatures = new Set();

    // Read master clean_teams.csv (filtered for baseline league teams)
    const baseLeagueTeams = [];
    const existingTeamKeys = new Map();

    if (fs.existsSync(MASTER_TEAMS_FILE)) {
        const masterRows = await readCsvFile(MASTER_TEAMS_FILE);
        for (const row of masterRows) {
            if (row.TEAM_NAME && row.LEAGUE !== 'Tournament Play Only') {
                baseLeagueTeams.push(row);
                const normKey = getNormalizedTeamKey(row.TEAM_NAME, row.CLUB, clubAliasesMap);
                existingTeamKeys.set(normKey, row);
                existingTeamKeys.set(makeTeamSlug(row.TEAM_NAME), row);
                existingTeamKeys.set(row.TEAM_NAME.toLowerCase().trim(), row);
            }
        }
    }

    const newLocalTeamsToAdd = [];

    const tournamentRows = await readCsvFile(INPUT_FILE);
    for (const row of tournamentRows) {
        if (!row.TEAM_NAME) continue;

        let originalName = row.TEAM_NAME.trim();
        let sanitized = sanitizeTeamName(originalName);
        let teamName = sanitized;
        let clubName = (row.CLUB_RAW && !/^\d+$/.test(row.CLUB_RAW.trim())) ? row.CLUB_RAW.trim() : "Independent";

        // 1. AI Mappings Check (exact raw match, then sanitized match)
        if (aiMappings[originalName]) {
            teamName = sanitizeTeamName(aiMappings[originalName].cleanName || teamName);
            clubName = aiMappings[originalName].clubName || clubName;
        } else if (aiMappings[sanitized]) {
            teamName = sanitizeTeamName(aiMappings[sanitized].cleanName || teamName);
            clubName = aiMappings[sanitized].clubName || clubName;
        } else {
            // 2. Fallback smart regex alias matching against team name
            let matchedAlias = false;
            for (const { regex, officialName } of sortedAliases) {
                if (regex.test(teamName)) {
                    clubName = officialName;
                    matchedAlias = true;
                    break;
                }
            }

            if (!matchedAlias && (clubName === "Independent" || !clubName || /^\d+$/.test(clubName))) {
                // Extract first 1 or 2 words from team name
                const cleanWords = teamName.replace(/[^a-zA-Z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 0);
                if (cleanWords.length >= 2 && !/^(U\d+|B\d+|G\d+|20\d\d)/i.test(cleanWords[0])) {
                    clubName = `${cleanWords[0]} ${cleanWords[1]}`;
                } else if (cleanWords.length >= 1) {
                    clubName = cleanWords[0];
                } else {
                    clubName = "Independent";
                }
            }
        }

        // Canonical Normalization for Club
        clubName = canonicalEngine.getCanonical(clubName);

        // Canonical Normalization for Team Name
        teamName = getCanonicalTeamName(teamName, clubName, clubAliasesMap);

        // Determine if Local Cincinnati Club
        const isLocalClub = verifiedClubSet.has(clubName.toLowerCase().trim());

        const signature = `${row.TOURNAMENT}|${row.DIVISION}|${teamName}`;
        if (seenSignatures.has(signature)) continue;
        seenSignatures.add(signature);

        cleanRecords.push({
            TOURNAMENT: row.TOURNAMENT,
            DIVISION: row.DIVISION,
            TEAM_NAME: teamName,
            CLUB: clubName,
            IS_LOCAL_CLUB: isLocalClub ? 'true' : 'false',
            STATE: row.STATE || '',
            SCHEDULE_LINK: row.SCHEDULE_LINK,
            PLATFORM: row.PLATFORM || 'GotSport'
        });

        // If local club and not yet in master clean_teams.csv, register for site profile
        if (isLocalClub) {
            const normKey = getNormalizedTeamKey(teamName, clubName, clubAliasesMap);
            const slugKey = makeTeamSlug(teamName);
            const rawKey = teamName.toLowerCase().trim();

            if (!existingTeamKeys.has(normKey) && !existingTeamKeys.has(slugKey) && !existingTeamKeys.has(rawKey)) {
                newLocalTeamsToAdd.push({
                    LEAGUE: 'Tournament Play Only',
                    DIVISION: row.DIVISION,
                    TEAM_NAME: teamName,
                    SCHEDULE_LINK: row.SCHEDULE_LINK,
                    CLUB: clubName
                });
                existingTeamKeys.set(normKey, true);
                existingTeamKeys.set(slugKey, true);
                existingTeamKeys.set(rawKey, true);
            }
        }
    }

    await writeCsvAtomic(
        OUTPUT_FILE,
        [
            { id: 'TOURNAMENT', title: 'TOURNAMENT' },
            { id: 'DIVISION', title: 'DIVISION' },
            { id: 'TEAM_NAME', title: 'TEAM_NAME' },
            { id: 'CLUB', title: 'CLUB' },
            { id: 'IS_LOCAL_CLUB', title: 'IS_LOCAL_CLUB' },
            { id: 'STATE', title: 'STATE' },
            { id: 'SCHEDULE_LINK', title: 'SCHEDULE_LINK' },
            { id: 'PLATFORM', title: 'PLATFORM' }
        ],
        cleanRecords,
        { allowEmpty: true }
    );
    console.log(`✨ Cleaned & Deduplicated ${cleanRecords.length} tournament team records.`);

    // Rewrite clean_teams.csv with base league teams + deduplicated tournament-only teams
    const masterTeamsList = [...baseLeagueTeams, ...newLocalTeamsToAdd];
    await writeCsvAtomic(
        MASTER_TEAMS_FILE,
        [
            { id: 'LEAGUE', title: 'LEAGUE' },
            { id: 'DIVISION', title: 'DIVISION' },
            { id: 'TEAM_NAME', title: 'TEAM_NAME' },
            { id: 'SCHEDULE_LINK', title: 'SCHEDULE_LINK' },
            { id: 'CLUB', title: 'CLUB' }
        ],
        masterTeamsList,
        { minRecords: baseLeagueTeams.length > 0 ? 1 : 0, allowEmpty: masterTeamsList.length === 0 }
    );
    console.log(`🎉 Master catalog synced: ${masterTeamsList.length} total unique teams (${baseLeagueTeams.length} league + ${newLocalTeamsToAdd.length} tournament-only).\n`);
}

cleanTournamentTeams().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
