/**
 * Unit tests for `../urlHelpers.js`: ReDoS-safe slug collapsing, legacy hyphenated slugs,
 * disk vs. Pretty URL path formatting, age paths, and `.html` extension stripping.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    makeSlug,
    makeLegacySlug,
    makeHtmlFilename,
    makePagePath,
    makeAgeSlug,
    makeAgePath,
    stripHtmlExt
} = require('../urlHelpers');

test('makeSlug collapses punctuation runs, trims edge hyphens, and handles empty inputs', () => {
    assert.equal(makeSlug('Oakwood United SC - G12/13 Gold'), 'oakwood-united-sc-g12-13-gold');
    assert.equal(makeSlug('Oakwood United SC G12/13 Gold'), 'oakwood-united-sc-g12-13-gold');
    assert.equal(makeSlug("Lord's Gym", 'club-'), 'club-lord-s-gym');
    assert.equal(makeSlug('---'), 'unknown');
    assert.equal(makeSlug('', 'team-'), 'team-unknown');
    assert.equal(makeLegacySlug("Lord's Gym F.C. BU9", 'team-'), 'team-lord-s-gym-f-c--bu9');
    assert.equal(makeLegacySlug('Cincinnati Elite BU09 Gold (2017/18)', 'team-'), 'team-cincinnati-elite-bu09-gold--2017-18-');
});

test('makeHtmlFilename and makePagePath produce disk .html names and Pretty URL paths consistently', () => {
    assert.equal(makeHtmlFilename("Lord's Gym", 'club-'), 'club-lord-s-gym.html');
    assert.equal(makePagePath("Lord's Gym", 'club-'), '/club-lord-s-gym');
    assert.equal(makePagePath('CPL', 'league-'), '/league-cpl');
});

test('makeAgeSlug and makeAgePath format Boys/Girls divisions cleanly and reject Unknown divisions', () => {
    assert.equal(makeAgeSlug('Boys U11'), 'boys-u11');
    assert.equal(makeAgePath('Boys U11'), '/boys-u11');
    assert.equal(makeAgePath('Girls High School'), '/girls-high-school');
    assert.equal(makeAgePath('Boys U14/15'), '/boys-u14-15');
    assert.equal(makeAgeSlug('Unknown'), '');
    assert.equal(makeAgePath('Unknown'), null);
    assert.equal(makeAgePath(''), null);
    assert.equal(makeAgePath(null), null);
});

test('stripHtmlExt normalizes index.html, .html suffixes, and leading slashes safely', () => {
    assert.equal(stripHtmlExt('index.html'), '/');
    assert.equal(stripHtmlExt('/index.html'), '/');
    assert.equal(stripHtmlExt('clubs.html'), '/clubs');
    assert.equal(stripHtmlExt('/club-lord-s-gym.html'), '/club-lord-s-gym');
    assert.equal(stripHtmlExt('//evil.com/x.html'), '/evil.com/x');
    assert.equal(stripHtmlExt('///evil.com'), '/evil.com');
    assert.equal(stripHtmlExt('tournaments'), '/tournaments');
    assert.equal(stripHtmlExt(''), '/');
});
