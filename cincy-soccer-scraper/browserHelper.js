const fs = require('fs');
const os = require('os');
const path = require('path');
const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const { safeCloseBrowser, isHeadedMode } = require('./pipelineSafety');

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

function getPuppeteerLaunchArgs(env = process.env) {
    const args = ['--disable-dev-shm-usage'];
    if (env && env.PUPPETEER_NO_SANDBOX === 'true') {
        args.push('--no-sandbox', '--disable-setuid-sandbox');
    }
    return args;
}

/**
 * Launches a Puppeteer browser and page with request interception
 * blocking non-essential resource types when running headless.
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

/**
 * Returns paired overwrite (initWriter) and append (appendWriter) CSV writers
 * for a given file path and header schema.
 */
function createCsvWriters(filePath, header) {
    return {
        initWriter: createCsvWriter({ path: filePath, header, append: false }),
        appendWriter: createCsvWriter({ path: filePath, header, append: true })
    };
}

module.exports = {
    getPuppeteerLaunchArgs,
    launchOptimizedPage,
    createCsvWriters,
    createHeadedSessionProfile,
    cleanupSessionProfile
};
