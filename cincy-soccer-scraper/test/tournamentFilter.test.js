const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTournamentArgs } = require('../tournamentFilter.js');

test('parseTournamentArgs returns all tournaments when args are empty or flags-only', () => {
    const empty = parseTournamentArgs([]);
    assert.equal(empty.isList, false);
    assert.equal(empty.matchedTournaments.length, 4);

    const headed = parseTournamentArgs(['--headed']);
    assert.equal(headed.isList, false);
    assert.equal(headed.rawTargets.length, 0);
    assert.equal(headed.matchedTournaments.length, 4);
});

test('parseTournamentArgs supports single, comma-separated, and --tournament= flag matching', () => {
    const party = parseTournamentArgs(['party']);
    assert.equal(party.matchedTournaments.length, 1);
    assert.equal(party.matchedTournaments[0].id, 'party-on-the-pitch-2026');

    const summer = parseTournamentArgs(['summer']);
    assert.equal(summer.matchedTournaments.length, 1);
    assert.equal(summer.matchedTournaments[0].id, 'summer-end-showdown-2026');

    const multi = parseTournamentArgs(['summer,kickoff']);
    assert.equal(multi.matchedTournaments.length, 2);
    const ids = multi.matchedTournaments.map((t) => t.id);
    assert.ok(ids.includes('summer-end-showdown-2026'));
    assert.ok(ids.includes('community-kickoff-2026'));

    const flagged = parseTournamentArgs(['--tournament=party-on-the-pitch-2026']);
    assert.equal(flagged.matchedTournaments.length, 1);
    assert.equal(flagged.matchedTournaments[0].id, 'party-on-the-pitch-2026');
});

test('parseTournamentArgs detects --list mode', () => {
    const listMode = parseTournamentArgs(['--list']);
    assert.equal(listMode.isList, true);
});
