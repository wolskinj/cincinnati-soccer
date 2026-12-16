/**
 * Unit tests for `browserHelper.js` Chrome OS sandbox default and `PUPPETEER_NO_SANDBOX=true` opt-in.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { getPuppeteerLaunchArgs } = require('../browserHelper.js');

test('getPuppeteerLaunchArgs keeps Chrome OS sandbox enabled by default', () => {
    const defaultArgs = getPuppeteerLaunchArgs({});
    assert.deepEqual(defaultArgs, ['--disable-dev-shm-usage']);
    assert.equal(defaultArgs.includes('--no-sandbox'), false);
    assert.equal(defaultArgs.includes('--disable-setuid-sandbox'), false);
});

test('getPuppeteerLaunchArgs adds sandbox bypass only when PUPPETEER_NO_SANDBOX=true', () => {
    const optInArgs = getPuppeteerLaunchArgs({ PUPPETEER_NO_SANDBOX: 'true' });
    assert.deepEqual(optInArgs, ['--disable-dev-shm-usage', '--no-sandbox', '--disable-setuid-sandbox']);
});
