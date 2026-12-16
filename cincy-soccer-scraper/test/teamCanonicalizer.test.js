/**
 * Unit tests for shared `../data/teamCanonicalizer.js` helpers (hosted here because `data/` has no standalone test runner).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    buildClubAliasesMap,
    getTeamSuffix,
    getCanonicalTeamName,
    getNormalizedTeamKey
} = require('../../data/teamCanonicalizer.js');

test('buildClubAliasesMap deduplicates aliases and sorts longest first', () => {
    const map = buildClubAliasesMap({
        'Kings Hammer': ['KH', 'Kings Hammer SC', 'Kings Hammer']
    });
    assert.deepEqual(map['Kings Hammer'], ['Kings Hammer SC', 'Kings Hammer', 'KH']);
});

test('getTeamSuffix strips club aliases, generic descriptors, and trailing state tags', () => {
    const aliases = buildClubAliasesMap({
        'Kings Hammer': ['Kings Hammer SC', 'KH']
    });
    assert.equal(getTeamSuffix('Kings Hammer SC B12 Academy (OH)', 'Kings Hammer', aliases), 'B12 Academy');
    assert.equal(getTeamSuffix('KH G14 Red (KY)', 'Kings Hammer', aliases), 'G14 Red');
    assert.equal(getTeamSuffix('', 'Kings Hammer', aliases), '');
});

test('getCanonicalTeamName removes repeated club prefixes and reconstructs canonical names', () => {
    const aliases = buildClubAliasesMap({
        'Cincinnati United': ['CU']
    });
    assert.equal(getCanonicalTeamName('CU B13 Premier (OH)', 'Cincinnati United', aliases), 'Cincinnati United B13 Premier');
    assert.equal(getCanonicalTeamName('Kings Hammer Kings Hammer G11', 'Kings Hammer', aliases), 'Kings Hammer G11');
    assert.equal(getCanonicalTeamName('Standalone FC (IN)', 'Independent', aliases), 'Standalone FC');
});

test('getNormalizedTeamKey normalizes punctuation and club casing into a deterministic dedupe key', () => {
    const aliases = buildClubAliasesMap({
        'Oakwood United SC': ['Oakwood United']
    });
    const keyA = getNormalizedTeamKey('Oakwood United SC G12/13 Gold', 'Oakwood United SC', aliases);
    const keyB = getNormalizedTeamKey('Oakwood United - G12/13 Gold (OH)', 'Oakwood United SC', aliases);
    assert.equal(keyA, keyB);
    assert.equal(keyA, 'oakwood united sc|g12 13 gold');
});
