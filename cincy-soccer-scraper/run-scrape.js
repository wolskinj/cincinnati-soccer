/**
 * League pipeline orchestrator: `scrape.js` -> `harvest.js` -> `ai-mapper.js` -> `clean.js`.
 * CLI / Env: pass `--headed` (or `HEADLESS=false` / `HEADED=true`) for interactive Chrome CAPTCHA verification.
 */
const { spawnSync } = require('child_process');
const path = require('path');

const STEPS = ['scrape.js', 'harvest.js', 'ai-mapper.js', 'clean.js'];

function runScrapePipeline(argv = process.argv.slice(2)) {
    const headed = argv.includes('--headed');
    const env = headed ? { ...process.env, HEADLESS: 'false' } : process.env;
    const stepArgs = headed ? ['--headed'] : [];

    for (const scriptName of STEPS) {
        const scriptPath = path.join(__dirname, scriptName);
        console.log(`\n▶️  Executing: node ${scriptName}${headed ? ' --headed' : ''}`);
        const result = spawnSync(process.execPath, [scriptPath, ...stepArgs], {
            stdio: 'inherit',
            env
        });
        if (result.status !== 0) {
            console.error(`\n❌ Step ${scriptName} failed with exit code ${result.status}. Pipeline aborted.`);
            process.exit(result.status || 1);
        }
    }
}

runScrapePipeline();
