/**
 * Unit and integration tests for `pipelineSafety.js` (CAPTCHA detection, headed pauses, atomic/staged CSV writes)
 * plus end-to-end `clean.js` (`cleanTeams`) deduplication using isolated temp fixtures.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    isHeadedMode,
    CaptchaBlockedError,
    isCaptchaUrlOrContent,
    assertNotCaptchaBlocked,
    readCsvFile,
    readJsonFileIfExists,
    writeFileAtomic,
    writeCsvAtomic,
    createStagedCsvSession
} = require('../pipelineSafety');
const { cleanTeams } = require('../clean');

test('isCaptchaUrlOrContent detects CAPTCHA URLs, Cloudflare challenges, and challenge text', () => {
    assert.equal(
        isCaptchaUrlOrContent('https://system.gotsport.com/org_event/events/55642/verify_captchas/new'),
        true
    );
    assert.equal(isCaptchaUrlOrContent('https://system.gotsport.com/captcha'), true);
    assert.equal(isCaptchaUrlOrContent('https://challenges.cloudflare.com/turnstile'), true);
    assert.equal(isCaptchaUrlOrContent('https://example.com', 'Title', 'Please complete the captcha'), true);
    assert.equal(isCaptchaUrlOrContent('https://example.com', 'Security Check', 'Are you a robot?'), true);
    assert.equal(isCaptchaUrlOrContent(null, undefined, null), false);
    assert.equal(
        isCaptchaUrlOrContent('https://system.gotsport.com/org_event/events/55642', 'GotSport', 'Boys U11 Premier Division'),
        false
    );
});

test('assertNotCaptchaBlocked detects both URL and DOM content CAPTCHA gates', async () => {
    const urlBlockedPage = {
        url: () => 'https://system.gotsport.com/org_event/events/55642/verify_captchas/new',
        evaluate: async () => ({ title: 'GotSport', bodySnippet: '' })
    };
    await assert.rejects(
        () => assertNotCaptchaBlocked(urlBlockedPage, 'CPL'),
        (err) => err instanceof CaptchaBlockedError && err.code === 'CAPTCHA_BLOCKED'
    );

    const domBlockedPage = {
        url: () => 'https://system.gotsport.com/org_event/events/55642',
        evaluate: async () => ({ title: 'Verify you are human', bodySnippet: 'Please complete the captcha below' })
    };
    await assert.rejects(
        () => assertNotCaptchaBlocked(domBlockedPage, 'CPL'),
        (err) => err instanceof CaptchaBlockedError && err.code === 'CAPTCHA_BLOCKED'
    );

    const normalPage = {
        url: () => 'https://system.gotsport.com/org_event/events/55642',
        evaluate: async () => ({ title: 'CPL Fall 2026', bodySnippet: 'Boys U11 Gold' })
    };
    await assert.doesNotReject(() => assertNotCaptchaBlocked(normalPage, 'CPL'));
});

test('writeFileAtomic overwrites target cleanly and leaves no temp files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cincy-atomic-'));
    try {
        const target = path.join(tmpDir, 'sample.json');
        fs.writeFileSync(target, '{"old":true}', 'utf8');

        await writeFileAtomic(target, '{"new":true}');
        assert.equal(fs.readFileSync(target, 'utf8'), '{"new":true}');

        const leftover = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp.'));
        assert.deepEqual(leftover, []);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('writeCsvAtomic enforces minRecords, supports allowEmpty, and preserves prior CSV on rejection', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cincy-csv-'));
    try {
        const target = path.join(tmpDir, 'teams.csv');
        const original = 'LEAGUE,TEAM_NAME\nCPL,Original FC\n';
        fs.writeFileSync(target, original, 'utf8');

        const header = [
            { id: 'league', title: 'LEAGUE' },
            { id: 'team', title: 'TEAM_NAME' }
        ];

        await assert.rejects(
            () => writeCsvAtomic(target, header, [], { minRecords: 1 }),
            /Refusing to overwrite/
        );
        assert.equal(fs.readFileSync(target, 'utf8'), original);

        await writeCsvAtomic(target, header, [{ league: 'CPL', team: 'Updated FC' }], { minRecords: 1 });
        const updated = fs.readFileSync(target, 'utf8');
        assert.match(updated, /Updated FC/);
        assert.doesNotMatch(updated, /Original FC/);

        await writeCsvAtomic(target, header, [], { allowEmpty: true });
        assert.equal(fs.readFileSync(target, 'utf8').trim(), 'LEAGUE,TEAM_NAME');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('createStagedCsvSession handles abort, empty/pre-init commit, and multi-batch commit cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cincy-stage-'));
    try {
        const target = path.join(tmpDir, 'all_teams.csv');
        const original = 'LEAGUE,TEAM_NAME\nCPL,Keep Me FC\n';
        fs.writeFileSync(target, original, 'utf8');

        const header = [
            { id: 'league', title: 'LEAGUE' },
            { id: 'team', title: 'TEAM_NAME' }
        ];

        const abortedSession = createStagedCsvSession(target, header);
        await abortedSession.init([]);
        await abortedSession.append([{ league: 'CPL', team: 'Partial FC' }]);
        abortedSession.abort();
        assert.equal(fs.readFileSync(target, 'utf8'), original);

        const preInitEmpty = createStagedCsvSession(target, header);
        await assert.rejects(() => preInitEmpty.commit({ minRecords: 1 }), /Refusing to overwrite/);
        assert.equal(fs.readFileSync(target, 'utf8'), original);

        const preInitAppend = createStagedCsvSession(target, header);
        await preInitAppend.append([{ league: 'CPL', team: 'Direct Append FC' }]);
        await preInitAppend.commit({ minRecords: 1 });
        assert.match(fs.readFileSync(target, 'utf8'), /Direct Append FC/);

        const okSession = createStagedCsvSession(target, header);
        await okSession.init([]);
        await okSession.append([{ league: 'CPL', team: 'Batch One FC' }]);
        await okSession.append([{ league: 'BPYSL', team: 'Batch Two FC' }]);
        await okSession.commit({ minRecords: 1 });

        const finalContent = fs.readFileSync(target, 'utf8');
        assert.match(finalContent, /Batch One FC/);
        assert.match(finalContent, /Batch Two FC/);

        const leftover = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp.'));
        assert.deepEqual(leftover, []);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('readCsvFile rejects cleanly when input CSV is missing', async () => {
    await assert.rejects(
        () => readCsvFile(path.join(os.tmpdir(), 'does-not-exist-cincy.csv')),
        { code: 'ENOENT' }
    );
});

test('cleanTeams end-to-end executes cleanly with isolated temp fixtures and deduplicates', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cincy-clean-'));
    try {
        const inputFile = path.join(tmpDir, 'all_teams.csv');
        const outputFile = path.join(tmpDir, 'clean_teams.csv');
        const clubMappingsFile = path.join(tmpDir, 'club_mappings.json');
        const aiMappingsFile = path.join(tmpDir, 'ai_team_mappings.json');

        fs.writeFileSync(
            inputFile,
            [
                'LEAGUE,DIVISION,TEAM_NAME,SCHEDULE_LINK',
                'CPL,Boys U11,Kings Hammer Kings Hammer B15 Blue (OH),https://example.com/1',
                'CPL,Boys U11,KHA B15 Blue,https://example.com/2',
                'BPYSL,Girls U12,Cincy SC Cincy SC G14 Gold,https://example.com/3'
            ].join('\n'),
            'utf8'
        );
        fs.writeFileSync(
            clubMappingsFile,
            JSON.stringify({
                'Kings Hammer': ['KHA', 'Kings Hammer'],
                'Cincy SC': ['Cincy SC']
            }),
            'utf8'
        );
        fs.writeFileSync(aiMappingsFile, JSON.stringify({}), 'utf8');

        const cleaned = await cleanTeams({
            inputFile,
            outputFile,
            clubMappingsFile,
            aiMappingsFile
        });

        assert.equal(cleaned.length, 2);
        const rows = await readCsvFile(outputFile);
        assert.equal(rows.length, 2);
        assert.equal(rows[0].CLUB, 'Kings Hammer');
        assert.equal(rows[1].CLUB, 'Cincy SC');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('isHeadedMode detects --headed flag and HEADLESS=false / HEADED=true env', () => {
    assert.equal(isHeadedMode(['--headed'], {}), true);
    assert.equal(isHeadedMode([], { HEADLESS: 'false' }), true);
    assert.equal(isHeadedMode([], { HEADLESS: '0' }), true);
    assert.equal(isHeadedMode([], { HEADED: 'true' }), true);
    assert.equal(isHeadedMode([], { HEADLESS: 'true' }), false);
    assert.equal(isHeadedMode([], {}), false);
});

test('assertNotCaptchaBlocked pauses for manual resolution in headed mode and rechecks state', async () => {
    let resolved = false;
    let promptCalled = 0;
    const resolvingPage = {
        url: () => (resolved ? 'https://system.gotsport.com/org_event/events/55642' : 'https://system.gotsport.com/org_event/events/55642/verify_captchas/new'),
        evaluate: async () => ({ title: 'CPL Fall 2026', bodySnippet: 'Boys U11 Gold' })
    };

    await assert.doesNotReject(() =>
        assertNotCaptchaBlocked(resolvingPage, 'CPL', {
            headed: true,
            promptFn: async () => {
                promptCalled++;
                resolved = true;
            }
        })
    );
    assert.equal(promptCalled, 1);

    const stillBlockedPage = {
        url: () => 'https://system.gotsport.com/org_event/events/55642/verify_captchas/new',
        evaluate: async () => ({ title: 'Verify', bodySnippet: 'Complete the captcha' })
    };
    await assert.rejects(
        () =>
            assertNotCaptchaBlocked(stillBlockedPage, 'CPL', {
                headed: true,
                promptFn: async () => {}
            }),
        (err) => err instanceof CaptchaBlockedError && err.code === 'CAPTCHA_BLOCKED'
    );
});

test('readJsonFileIfExists returns null when missing, parses valid JSON, and throws on corrupt JSON', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cincy-json-'));
    try {
        assert.equal(readJsonFileIfExists(path.join(tmpDir, 'missing.json')), null);

        const validFile = path.join(tmpDir, 'valid.json');
        fs.writeFileSync(validFile, '{"ok":true}', 'utf8');
        assert.deepEqual(readJsonFileIfExists(validFile), { ok: true });

        const corruptFile = path.join(tmpDir, 'corrupt.json');
        fs.writeFileSync(corruptFile, '{not valid json', 'utf8');
        assert.throws(() => readJsonFileIfExists(corruptFile), /Failed to parse JSON/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
