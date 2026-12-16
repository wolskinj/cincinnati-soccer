/**
 * League Pipeline Step 2: Visits each division in `data/scraped_divisions.csv` to harvest raw team rosters.
 * Output: `data/all_teams.csv` (staged atomically; recycles Chromium every 10 divisions using a shared headed profile).
 * CLI / Env: supports `--headed`, `HEADLESS=false`, `HEADED=true`, `PUPPETEER_NO_SANDBOX=true`.
 */
const path = require('path');
const { launchOptimizedPage, createHeadedSessionProfile, cleanupSessionProfile } = require('./browserHelper');
const {
    isHeadedMode,
    CaptchaBlockedError,
    assertNotCaptchaBlocked,
    readCsvFile,
    safeCloseBrowser,
    createStagedCsvSession
} = require('./pipelineSafety');

const BATCH_SIZE = 10;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function startHarvester() {
    const headed = isHeadedMode();
    console.log(`🚜 Harvester Robot (Resource Optimized & Batch Mode${headed ? ', Headed Mode' : ''}) starting...`);

    const divisions = await readCsvFile(path.join(__dirname, '../data/scraped_divisions.csv'));
    console.log(`🗺️ Loaded map with ${divisions.length} divisions.`);

    if (divisions.length === 0) {
        throw new Error('scraped_divisions.csv has 0 divisions. Aborting harvest without modifying all_teams.csv.');
    }

    const session = createStagedCsvSession(
        path.join(__dirname, '../data/all_teams.csv'),
        [
            {id: 'league', title: 'LEAGUE'},
            {id: 'division', title: 'DIVISION'},
            {id: 'team', title: 'TEAM_NAME'},
            {id: 'link', title: 'SCHEDULE_LINK'}
        ]
    );
    let failedDivisions = 0;

    const headedProfileDir = createHeadedSessionProfile(headed);

    try {
        await session.init([]);

        for (let i = 0; i < divisions.length; i += BATCH_SIZE) {
            const batch = divisions.slice(i, i + BATCH_SIZE);
            console.log(`\n📦 Processing Batch ${Math.floor(i / BATCH_SIZE) + 1} (Items ${i + 1} to ${i + batch.length})...`);
            
            const { browser, page } = await launchOptimizedPage({
                blockedResourceTypes: ['image', 'stylesheet', 'font', 'media'],
                userDataDir: headedProfileDir
            });
            
            const batchResults = [];

            try {
                for (const division of batch) {
                    console.log(`   Visiting: [${division.LEAGUE}] ${division.DIVISION_NAME}`);
                    
                    let success = false;
                    let attempt = 0;

                    while (attempt < 2 && !success) {
                        attempt++;
                        try {
                            await page.goto(division.LINK_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
                            await assertNotCaptchaBlocked(page, `${division.LEAGUE} ${division.DIVISION_NAME}`, { headed });

                            const teamsOnPage = await page.evaluate((currentDiv, currentLeague) => {
                                const uniqueTeams = new Map();
                                const links = document.querySelectorAll('td a[href*="team="]');

                                links.forEach(link => {
                                    const teamUrl = link.href;
                                    const teamName = link.innerText.trim();
                                    if (teamName && !uniqueTeams.has(teamUrl)) {
                                        uniqueTeams.set(teamUrl, {
                                            league: currentLeague, 
                                            division: currentDiv,
                                            team: teamName,
                                            link: teamUrl
                                        });
                                    }
                                });
                                return Array.from(uniqueTeams.values());
                            }, division.DIVISION_NAME, division.LEAGUE);

                            console.log(`      -> Found ${teamsOnPage.length} teams.`);
                            batchResults.push(...teamsOnPage);
                            success = true;
                            await sleep(250); 

                        } catch (error) {
                            if (error instanceof CaptchaBlockedError) {
                                throw error;
                            }
                            console.log(`      ⚠️ Attempt ${attempt} failed for ${division.DIVISION_NAME}: ${error.message}`);
                        }
                    }

                    if (!success) {
                        failedDivisions++;
                    }
                }
            } finally {
                await safeCloseBrowser(browser);
            }

            if (batchResults.length > 0) {
                await session.append(batchResults);
                console.log(`   💾 Staged ${batchResults.length} teams from this batch.`);
            }

            console.log("   ♻️  Browser recycled. Cooling down...");
            await sleep(500);
        }

        if (failedDivisions > 0) {
            throw new Error(
                `Aborted: ${failedDivisions} division(s) failed to harvest. Existing all_teams.csv preserved without partial overwrite.`
            );
        }

        await session.commit({ minRecords: 1 });
        console.log(`\n✅ ALL DONE! 'all_teams.csv' updated atomically with ${session.getWrittenCount()} teams.`);
    } catch (err) {
        session.abort();
        throw err;
    } finally {
        cleanupSessionProfile(headedProfileDir);
    }
}

startHarvester().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});