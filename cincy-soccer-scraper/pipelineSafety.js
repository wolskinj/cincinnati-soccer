/**
 * Fail-closed pipeline safety utilities for cincy-soccer-scraper:
 * - Headed interactive CAPTCHA detection and human-verification pauses
 * - Stream/atomic CSV and JSON file writes (preventing partial-scrape data loss)
 * - Staged multi-batch CSV sessions with minimum-record commit guards
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const csv = require('csv-parser');
const createCsvWriter = require('csv-writer').createObjectCsvWriter;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Determines whether Chrome should launch visibly so an operator can solve CAPTCHAs.
 * Honors `--headed` CLI flag, `HEADLESS=false|0|no`, or `HEADED=true|1|yes`.
 */
function isHeadedMode(argv = process.argv.slice(2), env = process.env) {
    if (Array.isArray(argv) && argv.includes('--headed')) {
        return true;
    }
    if (env && env.HEADLESS !== undefined && /^(false|0|no)$/i.test(String(env.HEADLESS).trim())) {
        return true;
    }
    if (env && env.HEADED !== undefined && /^(true|1|yes)$/i.test(String(env.HEADED).trim())) {
        return true;
    }
    return false;
}

function promptForEnter(promptText) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });
        rl.question(promptText, () => {
            rl.close();
            resolve();
        });
    });
}

class CaptchaBlockedError extends Error {
    constructor(contextLabel, url) {
        super(
            `CAPTCHA gate detected while scraping "${contextLabel}" (${url}). ` +
            `Aborting without modifying existing data files. If running interactively, rerun with --headed, HEADLESS=false, or HEADED=true to verify manually in Chrome.`
        );
        this.name = 'CaptchaBlockedError';
        this.code = 'CAPTCHA_BLOCKED';
        this.contextLabel = contextLabel;
        this.url = url;
    }
}

/**
 * Checks whether a URL path, document title, or initial body text matches known
 * GotSport `/verify_captchas/` or Cloudflare anti-bot challenge gates.
 */
function isCaptchaUrlOrContent(url, title = '', bodySnippet = '') {
    const urlStr = String(url || '');
    if (/\/verify_captchas\b|\/captcha\b|challenges\.cloudflare\.com/i.test(urlStr)) {
        return true;
    }
    const text = `${String(title || '')}\n${String(bodySnippet || '')}`;
    return /\b(verify_captchas|complete the captcha|verify you are human|are you a robot)\b/i.test(text);
}

async function detectCaptchaState(page) {
    const currentUrl = page.url();
    if (isCaptchaUrlOrContent(currentUrl)) {
        return { blocked: true, url: currentUrl };
    }
    const snapshot = await page.evaluate(() => ({
        title: document.title || '',
        bodySnippet: document.body && document.body.innerText ? document.body.innerText.slice(0, 500) : ''
    }));
    return {
        blocked: isCaptchaUrlOrContent(currentUrl, snapshot.title, snapshot.bodySnippet),
        url: currentUrl
    };
}

async function waitForManualCaptchaResolution(page, contextLabel, promptFn = promptForEnter) {
    console.warn(`\n🛑 CAPTCHA detected while scraping "${contextLabel}" (${page.url()}).`);
    console.warn('   Complete the manual verification in the open Chrome browser window.');
    await promptFn('   Press [Enter] in this terminal once verification has completed and the target page has loaded... ');
}

/**
 * Fail-closed gate invoked after Puppeteer navigations.
 * Throws `CaptchaBlockedError` immediately when headless; in headed mode, pauses
 * for manual Chrome verification and re-checks the page before continuing.
 */
async function assertNotCaptchaBlocked(page, contextLabel = 'target', options = {}) {
    const initial = await detectCaptchaState(page);
    if (!initial.blocked) {
        return;
    }
    if (!options.headed) {
        throw new CaptchaBlockedError(contextLabel, initial.url);
    }
    await waitForManualCaptchaResolution(page, contextLabel, options.promptFn);
    const recheck = await detectCaptchaState(page);
    if (recheck.blocked) {
        throw new CaptchaBlockedError(contextLabel, recheck.url);
    }
}

function readCsvFile(filePath) {
    return new Promise((resolve, reject) => {
        const rows = [];
        const stream = fs.createReadStream(filePath);
        const parser = csv();
        stream.on('error', reject);
        parser.on('error', reject);
        parser.on('data', (row) => rows.push(row));
        parser.on('end', () => resolve(rows));
        stream.pipe(parser);
    });
}

function readJsonFileIfExists(filePath) {
    if (!fs.existsSync(filePath)) {
        return null;
    }
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (e) {
        throw new Error(`Failed to parse JSON at ${filePath}: ${e.message}`);
    }
}

function sanitizeTeamName(rawName) {
    if (!rawName) return '';
    let name = rawName.trim().replace(/\s+/g, ' ');
    name = name.trim().replace(/\([A-Z]{2}\)$/i, '').trim();
    // Run duplicated-prefix collapse twice to catch triple or nested club repetitions.
    name = name.replace(/^(\b[\w\s]{2,25}?\b)\s+\1\b/i, '$1');
    name = name.replace(/^(\b[\w\s]{2,25}?\b)\s+\1\b/i, '$1');
    return name.trim();
}

/**
 * Compiles case-insensitive word-boundary alias matchers sorted longest-first
 * so multi-word club aliases take precedence over short acronyms.
 */
function buildSortedAliasMatchers(clubMappings) {
    const matchers = [];
    for (const [officialName, aliases] of Object.entries(clubMappings || {})) {
        for (const alias of aliases || []) {
            matchers.push({
                alias,
                regex: new RegExp('\\b' + alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i'),
                officialName
            });
        }
    }
    matchers.sort((a, b) => b.alias.length - a.alias.length);
    return matchers;
}

function makeTempPath(targetPath) {
    const dir = path.dirname(targetPath);
    const base = path.basename(targetPath);
    const rand = crypto.randomBytes(4).toString('hex');
    return path.join(dir, `.${base}.tmp.${process.pid}.${Date.now()}.${rand}`);
}

function safeUnlink(filePath) {
    try {
        if (filePath && fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    } catch {
        // Best-effort temp cleanup
    }
}

async function safeCloseBrowser(browser) {
    if (!browser) return;
    try {
        await browser.close();
    } catch {
        // Ignore close errors if browser already exited
    }
}

// Retry transient Windows file locks (EPERM/EBUSY/EACCES from indexers/AV) during atomic rename.
async function renameAtomic(tmpPath, targetPath) {
    const retryableCodes = new Set(['EPERM', 'EBUSY', 'EACCES']);
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            fs.renameSync(tmpPath, targetPath);
            return;
        } catch (err) {
            if (retryableCodes.has(err.code) && attempt < maxAttempts) {
                await sleep(25 * attempt);
                continue;
            }
            throw err;
        }
    }
}

/**
 * Atomically writes text content via a same-directory temp file, fsync, and rename.
 */
async function writeFileAtomic(targetPath, content) {
    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = makeTempPath(targetPath);
    let fd = null;
    try {
        fd = fs.openSync(tmpPath, 'w');
        fs.writeFileSync(fd, content, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        await renameAtomic(tmpPath, targetPath);
    } finally {
        if (fd !== null) {
            try {
                fs.closeSync(fd);
            } catch {
                // Ignore close error on cleanup
            }
        }
        safeUnlink(tmpPath);
    }
}

/**
 * Atomically writes CSV records unless `rows.length < minRecords` (without `allowEmpty`),
 * preserving the prior CSV file when a scrape yields too few rows.
 */
async function writeCsvAtomic(targetPath, header, records, { minRecords = 1, allowEmpty = false } = {}) {
    const rows = Array.isArray(records) ? records : [];
    if (!allowEmpty && rows.length < minRecords) {
        throw new Error(
            `Refusing to overwrite "${path.basename(targetPath)}": collected ${rows.length} record(s), minimum required is ${minRecords}. Existing data preserved.`
        );
    }

    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = makeTempPath(targetPath);
    try {
        const writer = createCsvWriter({ path: tmpPath, header, append: false });
        await writer.writeRecords(rows);
        await renameAtomic(tmpPath, targetPath);
    } finally {
        safeUnlink(tmpPath);
    }
}

/**
 * Buffers multi-batch CSV output in a staging temp file (`init` -> `append` -> `commit`/`abort`).
 * Auto-initializes on first `append` and keeps prior target data intact unless `commit` succeeds.
 */
function createStagedCsvSession(targetPath, header) {
    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
    const stagingPath = makeTempPath(targetPath);
    const initWriter = createCsvWriter({ path: stagingPath, header, append: false });
    const appendWriter = createCsvWriter({ path: stagingPath, header, append: true });

    let initialized = false;
    let writtenCount = 0;

    return {
        stagingPath,
        async init(initialRecords = []) {
            const rows = Array.isArray(initialRecords) ? initialRecords : [];
            await initWriter.writeRecords(rows);
            initialized = true;
            writtenCount = rows.length;
        },
        async append(records) {
            const rows = Array.isArray(records) ? records : [];
            if (!initialized) {
                await initWriter.writeRecords(rows);
                initialized = true;
                writtenCount = rows.length;
                return;
            }
            if (rows.length > 0) {
                await appendWriter.writeRecords(rows);
                writtenCount += rows.length;
            }
        },
        async commit({ minRecords = 1, allowEmpty = false } = {}) {
            try {
                if (!allowEmpty && writtenCount < minRecords) {
                    throw new Error(
                        `Refusing to overwrite "${path.basename(targetPath)}": staged ${writtenCount} record(s), minimum required is ${minRecords}. Existing data preserved.`
                    );
                }
                if (!initialized) {
                    await initWriter.writeRecords([]);
                    initialized = true;
                }
                await renameAtomic(stagingPath, targetPath);
            } finally {
                safeUnlink(stagingPath);
            }
        },
        abort() {
            safeUnlink(stagingPath);
        },
        getWrittenCount() {
            return writtenCount;
        }
    };
}

module.exports = {
    isHeadedMode,
    promptForEnter,
    waitForManualCaptchaResolution,
    CaptchaBlockedError,
    isCaptchaUrlOrContent,
    assertNotCaptchaBlocked,
    readCsvFile,
    readJsonFileIfExists,
    sanitizeTeamName,
    buildSortedAliasMatchers,
    safeCloseBrowser,
    writeFileAtomic,
    writeCsvAtomic,
    createStagedCsvSession
};
