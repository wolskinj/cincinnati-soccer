/**
 * League Pipeline Step 3: Enriches unmapped teams from `data/all_teams.csv` and `data/all_tournament_teams.csv`
 * using `cincy-soccer-scraper/club_mappings.json` context and Gemini `responseSchema` structured output.
 * Output: incrementally updates `data/ai_team_mappings.json` per batch (no-ops cleanly if `GEMINI_API_KEY` is unset).
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { buildCanonicalLookup } = require('./clubNormalizer');
const { readCsvFile, readJsonFileIfExists, writeFileAtomic } = require('./pipelineSafety');

const INPUT_CSV = path.join(__dirname, '../data/all_teams.csv');
const MAPPINGS_FILE = path.join(__dirname, '../data/ai_team_mappings.json');
const CLUB_MAPPINGS_FILE = path.join(__dirname, 'club_mappings.json');

const BATCH_SIZE = 100;

async function run() {
    console.log("🤖 AI Team Mapper Starting...");

    if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY.includes('your_api_key_here') || process.env.GEMINI_API_KEY.includes('your_actual_gemini_api_key_here')) {
        console.log("ℹ️ GEMINI_API_KEY is not set (or is using the default placeholder) in .env. Skipping AI mapping step.");
        return;
    }

    if (!fs.existsSync(INPUT_CSV)) {
        console.log("ℹ️ No all_teams.csv found yet. Skipping AI mapping step.");
        return;
    }

    const { GoogleGenAI, Type } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

    // 1. Load existing mapped data
    const existingMappings = readJsonFileIfExists(MAPPINGS_FILE) || {};
    if (Object.keys(existingMappings).length > 0) {
        console.log(`Loaded ${Object.keys(existingMappings).length} existing mappings.`);
    }

    // 2. Load club contexts
    const clubContext = readJsonFileIfExists(CLUB_MAPPINGS_FILE) || {};

    // 3. Collect all discovered clubs across existing mappings and context
    const discoveredClubs = new Set(Object.keys(clubContext));
    Object.values(existingMappings).forEach(m => {
        if (m.clubName && m.clubName !== 'Independent') {
            discoveredClubs.add(m.clubName);
        }
    });

    const canonicalEngine = buildCanonicalLookup(Array.from(discoveredClubs), clubContext);
    const clubsList = Array.from(new Set(Object.values(canonicalEngine.stemToCanonical))).sort((a, b) => a.localeCompare(b));

    // 4. Extract unique teams from CSVs
    const uniqueTeams = new Set();
    if (fs.existsSync(INPUT_CSV)) {
        const leagueRows = await readCsvFile(INPUT_CSV);
        for (const row of leagueRows) {
            if (row.TEAM_NAME) uniqueTeams.add(row.TEAM_NAME.trim());
        }
    }

    const TOURNAMENT_INPUT_CSV = path.join(__dirname, '../data/all_tournament_teams.csv');
    if (fs.existsSync(TOURNAMENT_INPUT_CSV)) {
        const tournRows = await readCsvFile(TOURNAMENT_INPUT_CSV);
        for (const row of tournRows) {
            if (row.TEAM_NAME) uniqueTeams.add(row.TEAM_NAME.trim());
        }
    }

    console.log(`Found ${uniqueTeams.size} unique teams across leagues and tournaments.`);

    // 5. Determine which teams need mapping
    const teamsToMap = [];
    for (const team of uniqueTeams) {
        if (!existingMappings[team]) {
            teamsToMap.push(team);
        }
    }

    if (teamsToMap.length === 0) {
        console.log("✅ All teams are already mapped!");
        return;
    }

    console.log(`Processing ${teamsToMap.length} unmapped teams in batches of ${BATCH_SIZE}...`);

    // 6. Process in batches
    for (let i = 0; i < teamsToMap.length; i += BATCH_SIZE) {
        const batch = teamsToMap.slice(i, i + BATCH_SIZE);
        const batchNum = Math.floor(i / BATCH_SIZE) + 1;
        const totalBatches = Math.ceil(teamsToMap.length / BATCH_SIZE);
        console.log(`Processing batch ${batchNum} / ${totalBatches}...`);

        const prompt = `
You are a data cleaning assistant for youth soccer teams.
I will give you a JSON array of raw team names.
Your task is to standardize these team names and map them to their official club.

Rules for Clean Name:
- Remove redundant repetitions of the club name. For example, "Real Soccer FC Real Soccer FC B2018" -> "Real Soccer FC B2018".
- Remove extra spaces.
- Keep the year/identifier (e.g. B2018, 17B, BU10).

Rules for Club Name:
- All teams belong strictly to the Greater Cincinnati, Northern Kentucky, and Southwestern Ohio geographic region.
- Map to one of these known local clubs if possible: ${clubsList.join(', ')}.
- Here are some known aliases to help you: ${JSON.stringify(clubContext)}.
- Always prioritize local Greater Cincinnati area club identities. Do NOT map local teams to out-of-region clubs from other cities or regions unless explicitly named.
- If it doesn't match a known club, guess the local club name from the first 1 or 2 words (e.g. "Ohio Premier B10" -> "Ohio Premier"), or use "Independent" if unclear.

Output Format:
You MUST return ONLY a raw JSON array of objects (no markdown, no backticks).
Format:
[
  {
    "originalName": "Raw Name Here",
    "cleanName": "Cleaned Name Here",
    "clubName": "Mapped Club Name Here"
  }
]

Input Teams:
${JSON.stringify(batch)}
        `;

        let success = false;
        let retries = 0;

        while (!success && retries < 5) {
            try {
                const response = await ai.models.generateContent({
                    model: 'gemini-2.5-flash',
                    contents: prompt,
                    config: {
                        responseMimeType: 'application/json',
                        responseSchema: {
                            type: Type.ARRAY,
                            items: {
                                type: Type.OBJECT,
                                properties: {
                                    originalName: { type: Type.STRING },
                                    cleanName: { type: Type.STRING },
                                    clubName: { type: Type.STRING }
                                },
                                required: ['originalName', 'cleanName', 'clubName']
                            }
                        }
                    }
                });
                const responseText = (response.text || '').trim();
                const mappedBatch = JSON.parse(responseText);
                if (!Array.isArray(mappedBatch)) {
                    throw new Error('Expected JSON array from Gemini structured output');
                }

                const batchInputSet = new Set(batch);
                for (const item of mappedBatch) {
                    if (item && batchInputSet.has(item.originalName) && item.cleanName && item.clubName) {
                        const canonicalClub = canonicalEngine.getCanonical(item.clubName);
                        existingMappings[item.originalName] = {
                            cleanName: item.cleanName,
                            clubName: canonicalClub
                        };
                    }
                }

                // Save after each batch atomically
                await writeFileAtomic(MAPPINGS_FILE, JSON.stringify(existingMappings, null, 2));
                success = true;

                // Wait 5 seconds between batches to respect 15 RPM rate limits
                await new Promise(r => setTimeout(r, 5000));

            } catch (error) {
                retries++;
                const isRetryable = error.status === 429 || error.status === 503 || (error.message && (error.message.includes('Quota exceeded') || error.message.includes('503') || error.message.includes('high demand')));
                
                if (isRetryable && retries < 5) {
                    const waitTime = error.status === 503 || (error.message && error.message.includes('503')) ? 5000 : 15000;
                    console.warn(`⚠️ Temporary error on batch ${batchNum} (${error.status || 'rate-limit/transient'}). Pausing for ${waitTime / 1000}s before retry ${retries}/4...`);
                    await new Promise(r => setTimeout(r, waitTime));
                } else {
                    throw new Error(`AI mapping failed on batch ${batchNum}: ${error.message || error}`);
                }
            }
        }
    }

    console.log("✅ Finished mapping teams!");
}

run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
