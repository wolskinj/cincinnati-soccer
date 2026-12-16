/**
 * League Pipeline Step 1: Scouts division links from GotSport events in `data/leagues.js`.
 * Output: `data/scraped_divisions.csv` (written atomically on success; fail-closed on CAPTCHA).
 * CLI / Env: supports `--headed`, `HEADLESS=false`, `HEADED=true`, `PUPPETEER_NO_SANDBOX=true`.
 */
const path = require('path');
const {
    isHeadedMode,
    CaptchaBlockedError,
    assertNotCaptchaBlocked,
    safeCloseBrowser,
    writeCsvAtomic
} = require('./pipelineSafety');
const { launchOptimizedPage } = require('./browserHelper');

const LEAGUES = require(path.join(__dirname, '../data/leagues.js'));

async function startRobot() {
    const headed = isHeadedMode();
    console.log(`🤖 Scout Robot (Multi-League Edition & Resource Optimized${headed ? ', Headed Mode' : ''}) starting...`);

    const { browser, page } = await launchOptimizedPage({
        blockedResourceTypes: ['image', 'stylesheet', 'font', 'media']
    });
    const masterList = [];
    let failedLeagues = 0;

    try {

        for (const league of LEAGUES) {
            if (!league.url || league.url.includes('REPLACE')) {
                console.log(`⚠️  Skipping ${league.name} (No URL provided yet)`);
                continue;
            }

            console.log(`🌎 Traveling to ${league.name}...`);
            
            let attempts = 0;
            let success = false;
            
            while (attempts < 2 && !success) {
                attempts++;
                try {
                    await page.goto(league.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
                    await assertNotCaptchaBlocked(page, league.name, { headed });

                    const leagueDivisions = await page.evaluate((leagueId) => {
                        const results = [];
                        const rows = document.querySelectorAll('div.row');
                        
                        rows.forEach(row => {
                            const nameEl = row.querySelector('.col-md-6 b');
                            const linkEl = row.querySelector('a.btn-primary-custom');

                            if (nameEl && linkEl) {
                                const name = nameEl.innerText.trim();
                                const url = linkEl.href;

                                if (url.includes('group=')) {
                                    results.push({
                                        league: leagueId,
                                        name: name,
                                        url: url
                                    });
                                }
                            }
                        });
                        return results;
                    }, league.id);

                    console.log(`   ✅ Found ${leagueDivisions.length} divisions in ${league.name}.`);
                    masterList.push(...leagueDivisions);
                    success = true;

                } catch (error) {
                    if (error instanceof CaptchaBlockedError) {
                        throw error;
                    }
                    console.log(`   ⚠️ Attempt ${attempts} error scanning ${league.name}: ${error.message}`);
                    if (attempts >= 2) {
                        failedLeagues++;
                        console.log(`   ❌ Failed to scan ${league.name} after 2 attempts.`);
                    }
                }
            }
        }
    } finally {
        await safeCloseBrowser(browser);
    }

    if (failedLeagues > 0) {
        throw new Error(
            `Aborted: ${failedLeagues} league(s) failed to scrape. Existing scraped_divisions.csv preserved without partial overwrite.`
        );
    }

    const outputPath = path.join(__dirname, '../data/scraped_divisions.csv');
    await writeCsvAtomic(
        outputPath,
        [
            {id: 'league', title: 'LEAGUE'},
            {id: 'name', title: 'DIVISION_NAME'},
            {id: 'url', title: 'LINK_URL'}
        ],
        masterList,
        { minRecords: 1 }
    );
    console.log(`💾 Saved ${masterList.length} total divisions to 'scraped_divisions.csv'`);
}

startRobot().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});