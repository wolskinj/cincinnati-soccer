const fs = require('fs');
const os = require('os');
const path = require('path');
const { safeCloseBrowser, isHeadedMode } = require('./pipelineSafety');

// Create a per-run Chrome profile in headed mode so CAPTCHA cookies persist across browser recycles.
function createHeadedSessionProfile(headed) {
    if (!headed) return null;
    return fs.mkdtempSync(path.join(os.tmpdir(), 'cincy-chrome-'));
}

function cleanupSessionProfile(profileDir) {
    if (!profileDir) return;
    try {
        fs.rmSync(profileDir, { recursive: true, force: true });
    } catch (e) {
        // Best-effort cleanup for temporary session profile
    }
}

/**
 * Returns Chrome launch flags, keeping OS sandboxing enabled unless `PUPPETEER_NO_SANDBOX=true`
 * is explicitly set for restricted container environments.
 */
function getPuppeteerLaunchArgs(env = process.env) {
    const args = ['--disable-dev-shm-usage'];
    if (env && env.PUPPETEER_NO_SANDBOX === 'true') {
        args.push('--no-sandbox', '--disable-setuid-sandbox');
    }
    return args;
}

/**
 * Launches a Puppeteer browser and configured page (`headless` defaults via `isHeadedMode()`).
 * Blocks non-essential assets in headless mode, disables interception when headed so CAPTCHAs render,
 * applies a 60s `protocolTimeout`, and closes the browser if page setup throws.
 *
 * @param {Object} [options]
 * @param {string[]} [options.blockedResourceTypes=['image', 'font', 'media']]
 * @param {string|null} [options.userAgent=null]
 * @param {boolean|string|undefined} [options.headless=undefined]
 * @param {string|null} [options.userDataDir=null]
 */
async function launchOptimizedPage({
    blockedResourceTypes = ['image', 'font', 'media'],
    userAgent = null,
    headless = undefined,
    userDataDir = null
} = {}) {
    const useHeaded = headless === false || (headless === undefined && isHeadedMode());
    const launchOptions = {
        args: getPuppeteerLaunchArgs(),
        protocolTimeout: 60000
    };
    if (useHeaded) {
        launchOptions.headless = false;
    } else if (headless !== undefined) {
        launchOptions.headless = headless;
    }
    if (userDataDir) {
        launchOptions.userDataDir = userDataDir;
    }
    const { default: puppeteer } = await import('puppeteer');
    const browser = await puppeteer.launch(launchOptions);
    try {
        const page = await browser.newPage();
        if (userAgent) {
            await page.setUserAgent(userAgent);
        }
        if (!useHeaded && Array.isArray(blockedResourceTypes) && blockedResourceTypes.length > 0) {
            await page.setRequestInterception(true);
            page.on('request', (req) => {
                if (blockedResourceTypes.includes(req.resourceType())) {
                    void req.abort();
                } else {
                    void req.continue();
                }
            });
        }
        return { browser, page };
    } catch (err) {
        await safeCloseBrowser(browser);
        throw err;
    }
}

module.exports = {
    getPuppeteerLaunchArgs,
    launchOptimizedPage,
    createHeadedSessionProfile,
    cleanupSessionProfile
};
