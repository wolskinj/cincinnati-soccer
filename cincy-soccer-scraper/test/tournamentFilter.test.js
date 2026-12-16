/**
 * Unit tests for `tournamentFilter.js` CLI argument parsing, asserting dynamically against `TOURNAMENTS.length`
 * and using an isolated `SAMPLE_TOURNAMENTS` fixture so seasonal tournament edits do not break assertions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTournamentArgs } = require('../tournamentFilter.js');
const TOURNAMENTS = require('../../data/tournaments');

const SAMPLE_TOURNAMENTS = [
    { id: 'party-on-the-pitch-2026', name: 'Party on the Pitch' },
    { id: 'summer-end-showdown-2026', name: 'Summer End Showdown' },
    { id: 'community-kickoff-2026', name: 'Community Kickoff Classic' }
];

test('parseTournamentArgs returns all tournaments when args are empty or flags-only', () => {
    const empty = parseTournamentArgs([]);
    assert.equal(empty.isList, false);
    assert.equal(empty.matchedTournaments.length, TOURNAMENTS.length);

    const headed = parseTournamentArgs(['--headed']);
    assert.equal(headed.isList, false);
    assert.equal(headed.rawTargets.length, 0);
    assert.equal(headed.matchedTournaments.length, TOURNAMENTS.length);
});

test('parseTournamentArgs supports single, comma-separated, and --tournament= flag matching', () => {
    const party = parseTournamentArgs(['party'], SAMPLE_TOURNAMENTS);
    assert.equal(party.matchedTournaments.length, 1);
    assert.equal(party.matchedTournaments[0].id, 'party-on-the-pitch-2026');

    const summer = parseTournamentArgs(['summer'], SAMPLE_TOURNAMENTS);
    assert.equal(summer.matchedTournaments.length, 1);
    assert.equal(summer.matchedTournaments[0].id, 'summer-end-showdown-2026');

    const multi = parseTournamentArgs(['summer,kickoff'], SAMPLE_TOURNAMENTS);
    assert.equal(multi.matchedTournaments.length, 2);
    const ids = multi.matchedTournaments.map((t) => t.id);
    assert.ok(ids.includes('summer-end-showdown-2026'));
    assert.ok(ids.includes('community-kickoff-2026'));

    const flagged = parseTournamentArgs(['--tournament=party-on-the-pitch-2026'], SAMPLE_TOURNAMENTS);
    assert.equal(flagged.matchedTournaments.length, 1);
    assert.equal(flagged.matchedTournaments[0].id, 'party-on-the-pitch-2026');
});

test('parseTournamentArgs detects --list mode', () => {
    const listMode = parseTournamentArgs(['--list']);
    assert.equal(listMode.isList, true);
});
