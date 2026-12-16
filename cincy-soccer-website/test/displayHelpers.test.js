/**
 * Unit tests for `../displayHelpers.js`: numeric age sorting, concatenated flight formatting,
 * venue `"City, ST"` parsing, and local-date `isPastTournament` checks.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    sortAgeGroups,
    formatDivisionLabel,
    parseVenueAddress,
    isPastTournament
} = require('../displayHelpers.js');

test('sortAgeGroups orders age groups numerically including slash ranges and keeps High School last', () => {
    const unsorted = [
        'Boys High School',
        'Boys U15',
        'Boys U14/15',
        'Boys U9',
        'Boys U14',
        'Boys U10'
    ];
    const sorted = [...unsorted].sort(sortAgeGroups);
    assert.deepEqual(sorted, [
        'Boys U9',
        'Boys U10',
        'Boys U14',
        'Boys U14/15',
        'Boys U15',
        'Boys High School'
    ]);

    const girlsSorted = ['Girls U15', 'Girls U14/15', 'Girls U8', 'Girls High School'].sort(sortAgeGroups);
    assert.deepEqual(girlsSorted, ['Girls U8', 'Girls U14/15', 'Girls U15', 'Girls High School']);
});

test('formatDivisionLabel inserts clean spacing and slash formatting for concatenated division names', () => {
    assert.equal(formatDivisionLabel('BU9Premier'), 'BU9 Premier');
    assert.equal(formatDivisionLabel('GU1415Black'), 'GU14/15 Black');
    assert.equal(formatDivisionLabel('BU11Gold'), 'BU11 Gold');
    assert.equal(formatDivisionLabel('Boys U12 Elite'), 'Boys U12 Elite');
    assert.equal(formatDivisionLabel('U13 Boys Red'), 'U13 Boys Red');
    assert.equal(formatDivisionLabel(''), '');
});

test('parseVenueAddress extracts locality and state from city strings', () => {
    assert.deepEqual(parseVenueAddress('Elizabethtown, KY'), {
        addressLocality: 'Elizabethtown',
        addressRegion: 'KY'
    });
    assert.deepEqual(parseVenueAddress('Loveland, OH'), {
        addressLocality: 'Loveland',
        addressRegion: 'OH'
    });
    assert.deepEqual(parseVenueAddress(''), {
        addressLocality: 'Cincinnati',
        addressRegion: 'OH'
    });
});

test('isPastTournament accurately identifies past vs active/upcoming tournaments', () => {
    const refDate = new Date(2026, 11, 14); // Dec 14, 2026 local
    assert.equal(isPastTournament('2026-08-09', refDate), true);
    assert.equal(isPastTournament('2026-12-14', refDate), false);
    assert.equal(isPastTournament('2026-12-20', refDate), false);
    assert.equal(isPastTournament('', refDate), false);
});
