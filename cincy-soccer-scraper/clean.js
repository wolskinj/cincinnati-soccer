/**
 * League Pipeline Step 4: Standardizes club and team names across `data/all_teams.csv` using
 * `data/ai_team_mappings.json`, `cincy-soccer-scraper/club_mappings.json`, `clubNormalizer.js`, and `data/teamCanonicalizer.js`.
 * Output: atomically writes `data/clean_teams.csv` and reconciles drifted canonical club names in `data/ai_team_mappings.json`.
 */
const fs = require('fs');
const path = require('path');
const { buildCanonicalLookup } = require('./clubNormalizer');
const { buildClubAliasesMap, getCanonicalTeamName, getNormalizedTeamKey } = require('../data/teamCanonicalizer');
const {
    readCsvFile,
    sanitizeTeamName,
    buildSortedAliasMatchers,
    writeFileAtomic,
    writeCsvAtomic
} = require('./pipelineSafety');

const DEFAULT_INPUT_FILE = path.join(__dirname, '../data/all_teams.csv');
const DEFAULT_OUTPUT_FILE = path.join(__dirname, '../data/clean_teams.csv');
const DEFAULT_CLUB_MAPPINGS_FILE = path.join(__dirname, 'club_mappings.json');
const DEFAULT_AI_MAPPINGS_FILE = path.join(__dirname, '../data/ai_team_mappings.json');

function loadJsonIfExists(filePath) {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

async function cleanTeams({
    inputFile = DEFAULT_INPUT_FILE,
    outputFile = DEFAULT_OUTPUT_FILE,
    clubMappingsFile = DEFAULT_CLUB_MAPPINGS_FILE,
    aiMappingsFile = DEFAULT_AI_MAPPINGS_FILE
} = {}) {
    const CLUB_MAPPINGS = loadJsonIfExists(clubMappingsFile);
    const aiMappings = loadJsonIfExists(aiMappingsFile);

    const discoveredClubs = new Set();
    Object.keys(CLUB_MAPPINGS).forEach((c) => discoveredClubs.add(c));
    Object.values(aiMappings).forEach((m) => {
        if (m && m.clubName && m.clubName !== 'Independent') {
            discoveredClubs.add(m.clubName);
        }
    });

    const canonicalEngine = buildCanonicalLookup(Array.from(discoveredClubs), CLUB_MAPPINGS);

    let aiDirty = false;
    for (const mapping of Object.values(aiMappings)) {
        if (mapping && mapping.clubName) {
            const canonical = canonicalEngine.getCanonical(mapping.clubName);
            if (canonical !== mapping.clubName) {
                mapping.clubName = canonical;
                aiDirty = true;
            }
        }
    }
    if (aiDirty) {
        await writeFileAtomic(aiMappingsFile, JSON.stringify(aiMappings, null, 2));
        console.log('🔄 Synchronized and canonicalized cached AI team mappings.');
    }

    const sortedAliases = buildSortedAliasMatchers(CLUB_MAPPINGS);
    const clubAliasesMap = buildClubAliasesMap(CLUB_MAPPINGS);

    const allTeams = [];
    const seenSignatures = new Set();

    console.log('🧼 Smart Refinery (with Deterministic Club Normalization & AI Deduplication) starting...');

    const rawRows = await readCsvFile(inputFile);
    for (const row of rawRows) {
        if (!row.TEAM_NAME) continue;

        const originalName = row.TEAM_NAME.trim();
        const sanitized = sanitizeTeamName(originalName);
        let teamName = sanitized;
        let clubName = 'Independent';

        if (aiMappings[originalName]) {
            teamName = sanitizeTeamName(aiMappings[originalName].cleanName || teamName);
            clubName = aiMappings[originalName].clubName || clubName;
        } else if (aiMappings[sanitized]) {
            teamName = sanitizeTeamName(aiMappings[sanitized].cleanName || teamName);
            clubName = aiMappings[sanitized].clubName || clubName;
        } else {
            for (const { regex, officialName } of sortedAliases) {
                if (regex.test(teamName)) {
                    clubName = officialName;
                    break;
                }
            }

            if (clubName === 'Independent') {
                const words = teamName.split(' ');
                clubName = words.length >= 2 ? `${words[0]} ${words[1]}` : words[0];
            }
        }

        clubName = canonicalEngine.getCanonical(clubName);
        teamName = getCanonicalTeamName(teamName, clubName, clubAliasesMap);

        const teamKey = getNormalizedTeamKey(teamName, clubName, clubAliasesMap);
        const signature = `${teamKey}|${row.DIVISION}|${row.LEAGUE}`;

        if (seenSignatures.has(signature)) {
            continue;
        }
        seenSignatures.add(signature);

        allTeams.push({
            ...row,
            TEAM_NAME: teamName,
            CLUB: clubName
        });
    }

    await writeCsvAtomic(
        outputFile,
        [
            { id: 'LEAGUE', title: 'LEAGUE' },
            { id: 'DIVISION', title: 'DIVISION' },
            { id: 'TEAM_NAME', title: 'TEAM_NAME' },
            { id: 'SCHEDULE_LINK', title: 'SCHEDULE_LINK' },
            { id: 'CLUB', title: 'CLUB' }
        ],
        allTeams,
        { minRecords: 1 }
    );
    console.log(`✨ Cleaned & Deduplicated. Final count: ${allTeams.length} unique teams.`);
    return allTeams;
}

if (require.main === module) {
    cleanTeams().catch((err) => {
        console.error(err);
        process.exitCode = 1;
    });
}

module.exports = { cleanTeams };
