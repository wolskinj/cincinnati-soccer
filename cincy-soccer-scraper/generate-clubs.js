/**
 * Club Enrichment CLI: Generates club descriptions and candidate websites in `data/clubs.json`
 * for active clubs discovered in `data/clean_teams.csv` via Gemini structured JSON output.
 * Env: requires `GEMINI_API_KEY` (skips cleanly if unset).
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { buildCanonicalLookup } = require('./clubNormalizer');
const { readCsvFile, readJsonFileIfExists, writeFileAtomic } = require('./pipelineSafety');

const CLUB_MAPPINGS_FILE = path.join(__dirname, 'club_mappings.json');
const CLEAN_TEAMS_FILE = path.join(__dirname, '../data/clean_teams.csv');
const OUTPUT_JSON = path.join(__dirname, '../data/clubs.json');

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
    console.log("📝 AI Club Description & Website Candidate Generator Starting...");

    if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY.includes('your_api_key_here') || process.env.GEMINI_API_KEY.includes('your_actual_gemini_api_key_here')) {
        console.error("❌ ERROR: GEMINI_API_KEY is not set (or is using the default placeholder) in .env");
        console.log("Please add your actual key to generate dynamic club descriptions.");
        process.exit(1);
    }

    const clubContext = readJsonFileIfExists(CLUB_MAPPINGS_FILE) || {};

    const rawClubs = new Set();
    Object.keys(clubContext).forEach(c => rawClubs.add(c));

    if (fs.existsSync(CLEAN_TEAMS_FILE)) {
        const rows = await readCsvFile(CLEAN_TEAMS_FILE);
        rows.forEach((row) => {
            const club = row.CLUB ? row.CLUB.trim() : '';
            if (club && club !== 'Independent') {
                rawClubs.add(club);
            }
        });
    }

    const canonicalEngine = buildCanonicalLookup(Array.from(rawClubs), clubContext);
    const clubsSet = new Set();
    rawClubs.forEach(c => {
        const canonical = canonicalEngine.getCanonical(c);
        if (canonical && canonical !== 'Independent') {
            clubsSet.add(canonical);
        }
    });

    // Load existing clubs.json to preserve user-confirmed overrides
    const existingClubsMap = {};
    const existingArr = readJsonFileIfExists(OUTPUT_JSON);
    if (Array.isArray(existingArr)) {
        existingArr.forEach(c => {
            if (c && c.name) {
                const canonicalName = canonicalEngine.getCanonical(c.name);
                existingClubsMap[canonicalName.toLowerCase()] = {
                    ...c,
                    name: canonicalName
                };
            }
        });
    }

    const { GoogleGenAI, Type } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

    const clubsList = Array.from(clubsSet).sort((a, b) => a.localeCompare(b));
    console.log(`Found ${clubsList.length} unique canonical clubs across CSV & mapping definitions.`);

    const BATCH_SIZE = 50;
    const allDescriptions = [];

    for (let i = 0; i < clubsList.length; i += BATCH_SIZE) {
        const batchClubs = clubsList.slice(i, i + BATCH_SIZE);
        const batchNum = Math.floor(i / BATCH_SIZE) + 1;
        const totalBatches = Math.ceil(clubsList.length / BATCH_SIZE);
        console.log(`Processing club batch ${batchNum} / ${totalBatches} (${batchClubs.length} clubs)...`);

        const prompt = `
You are an expert on youth soccer in the Greater Cincinnati and Southwestern Ohio area.
I will give you a list of local youth soccer clubs.
For each club:
1. Write a professional, supportive, and informative 2-3 sentence "about" blurb tailored for parents looking at youth soccer organizations.
2. Provide their official website URL (starting with http:// or https://) if you find a likely domain for this youth soccer club. If no website candidate is found, set "website" to null.
3. Set "confirmed" to true ONLY if you have 100% high confidence that the website is the official domain. Set "confirmed" to false if it is a candidate that should be manually verified by a human.

Output MUST be a raw JSON array of objects (no markdown, no backticks).
Format:
[
  {
    "name": "Club Name",
    "website": "https://www.exampleclub.com",
    "confirmed": true,
    "about": "Description here..."
  }
]

Input Clubs:
${JSON.stringify(batchClubs)}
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
                                    name: { type: Type.STRING },
                                    website: { type: Type.STRING, nullable: true },
                                    confirmed: { type: Type.BOOLEAN },
                                    about: { type: Type.STRING }
                                },
                                required: ['name', 'website', 'confirmed', 'about']
                            }
                        }
                    }
                });
                const responseText = (response.text || '').trim();
                const batchResults = JSON.parse(responseText);
                if (!Array.isArray(batchResults)) {
                    throw new Error('Expected JSON array from Gemini structured output');
                }

                // Merge with existing user overrides
                batchResults.forEach(item => {
                    if (!item || !item.name) return;
                    const canonicalName = canonicalEngine.getCanonical(item.name);
                    item.name = canonicalName;
                    const lowerName = canonicalName.toLowerCase();
                    const existing = existingClubsMap[lowerName];
                    
                    // If user previously confirmed/overrode a website, preserve user choice!
                    if (existing && existing.confirmed === true && existing.website) {
                        item.website = existing.website;
                        item.confirmed = true;
                    }
                });

                allDescriptions.push(...batchResults.filter(item => item && item.name));
                success = true;

            } catch (error) {
                retries++;
                if (retries < 5) {
                    console.warn(`⚠️ Error on batch ${batchNum} (Attempt ${retries}/5): ${error.message}`);
                    console.log(`Pausing for 10 seconds before retrying...`);
                    await sleep(10000);
                } else {
                    throw new Error(`Club description generation failed on batch ${batchNum}: ${error.message}`);
                }
            }
        }

        // Small pause between batches to prevent rate limits
        await sleep(2000);
    }

    if (clubsList.length > 0 && allDescriptions.length === 0) {
        throw new Error('All club generation batches failed. Aborting without overwriting data/clubs.json.');
    }

    // Preserve any existing clubs from clubs.json that were not returned in the current run
    Object.values(existingClubsMap).forEach(existing => {
        if (!allDescriptions.some(d => d.name.toLowerCase() === existing.name.toLowerCase())) {
            allDescriptions.push(existing);
        }
    });

    // Deduplicate allDescriptions by canonical name
    const finalDescriptionsMap = new Map();
    allDescriptions.forEach(item => {
        const canonical = canonicalEngine.getCanonical(item.name);
        const lower = canonical.toLowerCase();
        if (!finalDescriptionsMap.has(lower) || (item.confirmed && !finalDescriptionsMap.get(lower).confirmed)) {
            finalDescriptionsMap.set(lower, { ...item, name: canonical });
        }
    });

    const finalDescriptions = Array.from(finalDescriptionsMap.values()).sort((a, b) => a.name.localeCompare(b.name));

    await writeFileAtomic(OUTPUT_JSON, JSON.stringify(finalDescriptions, null, 4));
    console.log(`✅ Successfully generated descriptions & website candidates for ${finalDescriptions.length} clubs!`);
    console.log(`Saved to data/clubs.json`);
}

run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
