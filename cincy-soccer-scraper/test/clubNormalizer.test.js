/**
 * Unit tests for `clubNormalizer.js` stem expansion, canonical club selection, and alias clustering.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getClubStem,
    pickCanonicalName,
    buildCanonicalLookup
} = require('../clubNormalizer.js');

test('getClubStem expands regional shorthand and strips organizational suffixes', () => {
    assert.equal(getClubStem('NKY Soccer Club'), 'northern kentucky');
    assert.equal(getClubStem('Cincy Youth Soccer Association'), 'cincinnati');
    assert.equal(getClubStem('NW & West Athletic Club'), 'northwest and west');
    assert.equal(getClubStem(''), '');
});

test('pickCanonicalName prefers formal club designations cleanly', () => {
    assert.equal(pickCanonicalName([]), 'Independent');
    assert.equal(pickCanonicalName(['FC']), 'FC');
    assert.equal(
        pickCanonicalName(['Oak Hills', 'Oak Hills Youth Athletics', 'Oak Hills SC']),
        'Oak Hills Youth Athletics'
    );
});

test('buildCanonicalLookup resolves explicit aliases, stem clusters, and Independent fallback', () => {
    const lookup = buildCanonicalLookup(
        ['Kings Hammer SC', 'Kings Hammer', 'West Cincy Soccer Club', 'West Cincy SC'],
        { 'Kings Hammer': ['KH', 'Kings Hammer SC'] }
    );
    assert.equal(lookup.getCanonical('kh'), 'Kings Hammer');
    assert.equal(lookup.getCanonical('Kings Hammer'), 'Kings Hammer');
    assert.equal(lookup.getCanonical('West Cincy SC'), 'West Cincy Soccer Club');
    assert.equal(lookup.getCanonical('West Cincy Soccer Club'), 'West Cincy Soccer Club');
    assert.equal(lookup.getCanonical('Independent'), 'Independent');
    assert.equal(lookup.getCanonical('Brand New Club'), 'Brand New Club');
});
