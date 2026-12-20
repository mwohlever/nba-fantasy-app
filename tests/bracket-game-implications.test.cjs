/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function(request, ...args) { return resolve.call(this, request.startsWith('@/') ? path.join(root, request.slice(2)) : request, ...args); };
require.extensions['.ts'] = function(module, filename) {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename }).outputText, filename);
};
const { deriveGameImplications } = require('../lib/bracket/gameImplications.ts');
const { matchesImplicationContext } = require('../lib/bracket/implicationsContext.ts');
const topology = { games: [
  { id: 'left', roundKey: 'semi', roundOrder: 1, gameOrder: 1, sources: [{ type: 'team', teamId: 'A' }, { type: 'team', teamId: 'B' }] },
  { id: 'right', roundKey: 'semi', roundOrder: 1, gameOrder: 2, sources: [{ type: 'team', teamId: 'C' }, { type: 'team', teamId: 'D' }] },
  { id: 'final', roundKey: 'title', roundOrder: 2, gameOrder: 1, sources: [{ type: 'winner', gameId: 'left' }, { type: 'winner', gameId: 'right' }] },
] };
const entry = (id, picks = { left: 'A', right: 'C', final: 'C' }, rules = { semi: 3, title: 17 }) => ({ id, label: `Entry ${id}`, picks, rules });
const subject = entry(2);
const rival = entry(3, { left: 'A', right: 'D', final: 'A' }, { semi: 7, title: 31 });
const analyze = (changes = {}) => deriveGameImplications({ topology, gameId: 'left', results: {}, subject, rivals: [subject, rival, entry(4, { left: 'B', right: 'C', final: 'B' })], ...changes });

test('each entry uses its own rules, and only the viewed entry is excluded from rivals', () => {
  const result = analyze();
  assert.equal(result.totalEntries, 3);
  assert.equal(result.otherEntries, 2);
  const win = result.outcomes.find(row => row.teamId === 'A');
  assert.equal(win.subject.immediatePoints, 3);
  assert.equal(win.rivals[0].immediatePoints, 7);
  assert.equal(win.rivals[0].immediateDifference, -4);
  const loss = result.outcomes.find(row => row.teamId === 'B');
  assert.equal(loss.rivals[0].futureCeilingLost, 31);
  assert.equal(loss.subject.futureCeilingLost, 0);
});
test('win now, lose later is structured with rival champion and longer paths', () => {
  const row = analyze().exposure.find(row => row.teamId === 'A');
  assert.deepEqual(row.nextDifferentPick, { gameId: 'final', roundKey: 'title', teamId: 'C' });
  assert.equal(row.longerRivalPaths.length, 1);
  assert.equal(row.championEntries[0].entryId, 3);
  assert.equal(row.championEntries[0].alive, true);
  assert.equal(row.selectedCount, 2);
});
test('wrong predicted opponent does not invalidate a correct downstream winner', () => {
  const result = analyze({ gameId: 'final', results: { left: 'A', right: 'C' }, subject: rival });
  assert.equal(result.subject.eligibleToScore, true);
  assert.equal(result.outcomes.find(row => row.teamId === 'A').subject.immediatePoints, 31);
});
test('eliminated and incomplete picks have no imaginary scoring potential', () => {
  const result = analyze({ gameId: 'final', results: { left: 'B', right: 'C' }, subject: rival });
  assert.equal(result.subject.pickStatus, 'eliminated');
  assert.equal(result.subject.eligibleToScore, false);
  assert.ok(result.outcomes.every(row => row.subject.immediatePoints === 0));
  const incomplete = analyze({ subject: entry(2, {}), rivals: null });
  assert.equal(incomplete.subject.pickStatus, 'unmade');
  assert.equal(incomplete.subject.remainingPotential, 0);
  assert.equal(incomplete.totalEntries, null);
});
test('unresolved participants give conditional exposure without an invented matchup', () => {
  const result = analyze({ gameId: 'final' });
  assert.equal(result.matchupConfirmed, false);
  assert.deepEqual(result.participants, [null, null]);
  assert.equal(result.outcomes.length, 0);
  assert.deepEqual(result.exposure.map(row => row.teamId), ['A', 'B', 'C', 'D']);
  assert.equal(result.exposure.find(row => row.teamId === 'C').immediatePointsIfWinner, 17);
});
test('official final retains both pre-result paths despite an incompatible later final', () => {
  const result = analyze({ results: { left: 'B', right: 'C', final: 'C' } });
  assert.equal(result.outcomes.length, 2);
  const confirmed = result.outcomes.find(row => row.confirmed);
  const alternate = result.outcomes.find(row => !row.confirmed);
  assert.equal(confirmed.teamId, 'B');
  assert.equal(confirmed.rivals[0].futureCeilingLost, 31);
  assert.equal(alternate.teamId, 'A');
  assert.equal(alternate.rivals[0].immediatePoints, 7);
  assert.equal(result.exposure.find(row => row.teamId === 'A').rivalExposure[0].futurePicks[0].points, 31);
  assert.equal(result.exposure.find(row => row.teamId === 'A').rivalExposure[0].currentFuturePoints, 0);
  const earlier = analyze({ results: { left: 'B', right: 'C' } });
  assert.deepEqual(result.outcomes, earlier.outcomes);
  assert.equal(result.exposure.find(row => row.teamId === 'A').championEntries[0].alive, false);
  assert.equal(result.subject.pointsEarned, 20);
});
test('unanimous picks and zero-point rounds produce zero differential without hiding pick exposure', () => {
  const zero = entry(2, { left: 'A', right: 'C', final: 'A' }, { semi: 0, title: 0 });
  const result = analyze({ subject: zero, rivals: [zero, { ...zero, id: 3 }] });
  assert.equal(result.exposure[0].selectedCount, 2);
  assert.ok(result.outcomes.every(row => row.sameImmediatePoints));
  assert.equal(result.outcomes[1].subject.futureCeilingLost, 0);
  assert.equal(result.outcomes[1].subject.lostPicks.length, 1);
});
test('analysis does not mutate any source input', () => {
  const input = { topology, gameId: 'left', results: {}, subject, rivals: [rival] };
  const serialized = JSON.stringify(input);
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } };
  freeze(input); deriveGameImplications(input);
  assert.equal(JSON.stringify(input), serialized);
});
test('client identity rejects different games, entries, draft numbers and contests', () => {
  const response = { contestId: 'g1', competitionId: 1, game: { gameId: 'left' }, subject: { contestId: 'g1', competitionId: 1, entryId: 2, entrantId: 'josh', bracketNumber: 2 } };
  assert.equal(matchesImplicationContext(response, 'g1', 'left', { entryId: 2 }), true);
  assert.equal(matchesImplicationContext(response, 'g2', 'left', { entryId: 2 }), false);
  assert.equal(matchesImplicationContext(response, 'g1', 'right', { entryId: 2 }), false);
  assert.equal(matchesImplicationContext(response, 'g1', 'left', { entryId: 1 }), false);
  assert.equal(matchesImplicationContext(response, 'g1', 'left', { entrantId: 'josh', bracketNumber: 1 }), false);
});

// In-memory Supabase fixture executes the real contest access reader and implications loader.
let tables, queries, activeLeague = 'league1', enabled = true, assistantUser = null;
const admin = { from(table) {
  const filters = []; let orClause = null; let single = false;
  const query = {
    select() { return query; }, not() { return query; }, limit() { return query; }, eq(key, value) { filters.push(row => row[key] === value); return query; },
    lte(key, value) { filters.push(row => row[key] <= value); return query; },
    in(key, values) { filters.push(row => values.includes(row[key])); return query; },
    or(value) { orClause = value; return query; }, order() { return query; }, maybeSingle() { single = true; return query; },
    then(resolve) {
      queries.push(table);
      let rows = (tables[table] ?? []).filter(row => filters.every(filter => filter(row)));
      if (orClause) rows = rows.filter(row => orClause.split(',').some(clause => { const [key, , value] = clause.split('.'); return row[key] === value; }));
      return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(resolve);
    },
  }; return query;
} };
Module._load = function(request, parent, isMain) {
  if (request === 'server-only') return {};
  if (request === 'next/cache') return { unstable_cache: (fn) => {
    const cache = new Map();
    return (...args) => {
      if (!probabilityProviderFixture) return Promise.resolve({ status: 'unavailable', reason: 'not_configured' });
      const key = JSON.stringify(args);
      if (!cache.has(key)) cache.set(key, fn(...args));
      return cache.get(key);
    };
  } };
  if (request === '@/lib/auth') return { getCurrentUser: async (options) => { assert.equal(options.readOnly, true); return assistantUser; } };
  if (request === '@/lib/supabaseAdmin') return { supabaseAdmin: admin };
  if (request === '@/lib/bracket/access') return { getBracketChallengeAccess: async () => enabled ? ({ context: { group: { id: activeLeague === 'league1' ? 'group1' : 'group2', name: 'Group', slug: 'group' }, canAdministerGroup: false }, league: { id: activeLeague, name: 'CFP', slug: 'cfp' } }) : null };
  return load.call(this, request, parent, isMain);
};
let probabilityProviderFixture = false;
const { getBracketGameImplications } = require('../lib/bracket/gameImplications.server.ts');
const { loadBracketAssistantTools } = require('../lib/bracket/assistant/access.server.ts');
require('../lib/bracket/liveScores.server.ts');
Module._load = load;
Module._resolveFilename = resolve;
function setup(locked = true) {
  queries = [];
  activeLeague = 'league1';
  enabled = true;
  const josh = { id: 'josh', display_name: 'Josh', account_user_id: 'B', managing_user_id: null, is_active: true };
  const managed = { id: 'managed', display_name: 'Managed', account_user_id: null, managing_user_id: 'A', is_active: true };
  const master = (id, entrantId, number) => ({ id, entrant_id: entrantId, competition_id: 1, bracket_number: number, name: null });
  const masters = [master('m1', 'josh', 1), master('m2', 'managed', 1), master('m3', 'managed', 2)];
  const entrants = [josh, managed];
  const rows = masters.map((m, i) => ({ id: i + 1, entrant_id: m.entrant_id, master_bracket_id: m.id, contest_id: 'contest1', competition_id: 1,
    locked_at: locked ? '2026-01-01' : null, picks_snapshot: locked ? (i === 0 ? subject.picks : rival.picks) : null,
    rules_snapshot: locked ? { scoring: { roundPoints: i === 0 ? subject.rules : rival.rules } } : null,
    bracket_entrants: entrants.find(e => e.id === m.entrant_id), bracket_master_brackets: m }));
  tables = {
    bracket_contests: [{ id: 'contest1', league_id: 'league1', competition_id: 1, status: locked ? 'locked' : 'open', lock_at: null, max_brackets_per_entrant: 3, rules_snapshot: { scoring: { roundPoints: { semi: 1, title: 2 } } } },
      { id: 'other-group', league_id: 'league2', competition_id: 1 }],
    bracket_competitions: [{ id: 1, sport_key: 'college_football', format_key: 'cfp', topology_version: 1 }],
    bracket_games: topology.games.map((game, index) => ({ id: index + 1, competition_id: 1, game_key: game.id, round_key: game.roundKey,
      round_order: game.roundOrder, game_order: game.gameOrder, status: 'scheduled', winner_team_id: null,
      source_a_team_id: game.sources[0].teamId ?? null, source_b_team_id: game.sources[1].teamId ?? null,
      source_a_game_id: game.sources[0].gameId === 'left' ? 1 : null, source_b_game_id: game.sources[1].gameId === 'right' ? 2 : null,
      scheduled_at: null, provider_event_id: `event${index}` })),
    bracket_competition_teams: [], bracket_entrants: entrants, bracket_master_brackets: masters, bracket_entries: rows,
    bracket_master_picks: [{ master_bracket_id: 'm2', competition_id: 1, game_id: 1, picked_team_id: 'B' }],
  };
}
const user = { id: 'A', displayName: 'Viewer A' };
test('missing active Group or enabled bracket league denies access before any contest query', async () => {
  setup(); enabled = false;
  assert.equal(await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' }), null);
  assert.equal(queries.length, 0);
});
test('Viewer A analyzes B’s admitted frozen bracket, never A’s default', async () => {
  setup();
  const result = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(result.subject.entrantId, 'josh');
  assert.equal(result.subject.entrantName, 'Josh');
  assert.equal(result.subject.isAccountOwner, false);
  assert.equal(result.analysis.subject.pick, 'A');
  assert.equal(result.analysis.outcomes[0].subject.immediatePoints, 3);
  assert.equal(result.analysis.otherEntries, 2);
  assert.ok(!queries.includes('bracket_master_picks'));
});
test('the server distinguishes account ownership from managed ownership for safe defaults and address', async () => {
  setup();
  const own = await getBracketGameImplications({ ...user, id: 'B' }, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(own.subject.isAccountOwner, true);
  const managed = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
  assert.equal(managed.subject.isAccountOwner, false);
  assert.equal(managed.subject.entrantName, 'Managed');
});
test('managed entrants and multiple brackets are separate subjects and comparisons', async () => {
  setup();
  const result = await getBracketGameImplications(user, 'contest1', { entrantId: 'managed', bracketNumber: 2, gameId: 'left' });
  assert.equal(result.subject.entryId, 3);
  assert.equal(result.subject.bracketNumber, 2);
  assert.equal(result.analysis.otherEntries, 2);
});
test('same master in another Group contest cannot leak or supply scoring rules', async () => {
  setup();
  tables.bracket_entries.push({ ...tables.bracket_entries[0], id: 99, contest_id: 'other-group', picks_snapshot: { left: 'B' }, rules_snapshot: { scoring: { roundPoints: { semi: 999, title: 999 } } } });
  assert.equal(await getBracketGameImplications(user, 'other-group', { entryId: 99, gameId: 'left' }), null);
  assert.ok('error' in await getBracketGameImplications(user, 'contest1', { entryId: 99, gameId: 'left' }));
  const valid = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(valid.analysis.totalEntries, 3);
  assert.equal(valid.analysis.outcomes[0].subject.immediatePoints, 3);
  tables.bracket_contests[1] = { ...tables.bracket_contests[0], id: 'other-group', league_id: 'league2' };
  activeLeague = 'league2';
  const second = await getBracketGameImplications(user, 'other-group', { entryId: 99, gameId: 'left' });
  assert.equal(second.subject.masterBracketId, valid.subject.masterBracketId);
  assert.equal(second.subject.entryId, 99);
  assert.equal(second.analysis.totalEntries, 1);
  assert.deepEqual(valid.competitionScenarios.current.entries.map(row => row.entryId), [1, 2, 3]);
  assert.deepEqual(second.competitionScenarios.current.entries.map(row => row.entryId), [99]);
  assert.equal(second.analysis.subject.pick, "B");
  assert.equal(second.analysis.outcomes.find(row => row.teamId === "B").subject.immediatePoints, 999);
  assert.equal(await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' }), null);
});
test('pre-lock managed draft is personal only; other entrant picks remain private', async () => {
  setup(false);
  const result = await getBracketGameImplications(user, 'contest1', { entrantId: 'managed', bracketNumber: 1, gameId: 'left' });
  assert.equal(result.subject.snapshotStatus, 'draft');
  assert.equal(result.analysis.subject.pick, 'B');
  assert.equal(result.analysis.outcomes[1].subject.immediatePoints, 1);
  assert.equal(result.poolState, 'pre_lock');
  assert.equal(result.analysis.totalEntries, null);
  assert.equal(result.competitionScenarios, undefined);
  assert.ok(result.analysis.exposure.every(row => row.championEntries === null && row.selectedCount === null));
  assert.ok(result.subjects.every(row => row.entrantId === 'managed'));
  assert.ok('error' in await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' }));
});
test('missing snapshots preserve personal insight but suppress every Group comparison', async () => {
  setup(); tables.bracket_entries[2].picks_snapshot = null;
  const result = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(result.poolState, 'freezing');
  assert.equal(result.competitionScenarios, undefined);
  assert.equal(result.analysis.subject.pick, 'A');
  assert.equal(result.analysis.outcomes[0].rivals, null);
  const pending = await getBracketGameImplications(user, 'contest1', { entryId: 3, gameId: 'left' });
  assert.equal(pending.readiness, 'snapshot_pending');
  assert.equal(pending.analysis, null);
});
test('invalid rival scoring snapshots keep personal analysis available and comparisons pending', async () => {
  setup(); tables.bracket_entries[2].rules_snapshot = { scoring: {} };
  assert.equal((await getBracketGameImplications(user, "contest1", {})).poolState, "freezing");
  const result = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(result.poolState, 'freezing');
  assert.equal(result.competitionScenarios, undefined);
  assert.equal(result.analysis.subject.pick, 'A');
  assert.equal(result.analysis.otherEntries, null);
});
test('pre-lock owner can analyze an existing unadmitted master without creating or admitting it', async () => {
  setup(false); tables.bracket_entries = tables.bracket_entries.filter(row => row.id !== 2);
  const result = await getBracketGameImplications(user, 'contest1', { entrantId: 'managed', bracketNumber: 1, gameId: 'left' });
  assert.equal(result.subject.entryId, null);
  assert.equal(result.subject.snapshotStatus, 'draft');
  assert.equal(result.analysis.subject.pick, 'B');
  assert.equal(tables.bracket_entries.length, 2);
});
test('early frozen owned entry uses its snapshot; an incomplete frozen entry never falls back to mutable draft picks', async () => {
  setup(false);
  tables.bracket_entries[1].locked_at = '2026-01-01';
  tables.bracket_entries[1].picks_snapshot = rival.picks;
  tables.bracket_entries[1].rules_snapshot = { scoring: { roundPoints: rival.rules } };
  const frozen = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
  assert.equal(frozen.subject.snapshotStatus, 'frozen');
  assert.equal(frozen.analysis.subject.pick, 'A');
  assert.equal(frozen.analysis.outcomes[0].subject.immediatePoints, 7);
  assert.equal(queries.includes('bracket_master_picks'), false);
  tables.bracket_entries[1].rules_snapshot = null;
  const pending = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
  assert.equal(pending.readiness, 'snapshot_pending');
  assert.equal(pending.analysis, null);
  assert.equal(queries.includes('bracket_master_picks'), false);
});
test('unknown game, foreign master competition and omitted subject cannot default silently', async () => {
  setup();
  assert.ok('error' in await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'foreign' }));
  const empty = await getBracketGameImplications(user, 'contest1', { gameId: 'left' });
  assert.equal(empty.readiness, 'selection_required');
  assert.equal(empty.subject, null);
  tables.bracket_entries[0].bracket_master_brackets = { ...tables.bracket_entries[0].bracket_master_brackets, competition_id: 2 };
  assert.ok('error' in await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' }));
});
test('persisted results alone confirm advancement, never provider metadata or a live lead', async () => {
  setup(); tables.bracket_games[0].status = 'in_progress'; tables.bracket_games[0].metadata = { providerStatus: 'post', winner: 'A' };
  const pending = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(pending.game.officialWinner, null);
  assert.equal(pending.analysis.outcomes.length, 2);
  tables.bracket_games[0].status = 'final'; tables.bracket_games[0].winner_team_id = 'A';
  const final = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(final.analysis.outcomes.filter(row => row.confirmed).length, 1);
  assert.equal(final.analysis.subject.gamePointsEarned, 3);
  assert.notEqual(final.freshness.resultsVersion, pending.freshness.resultsVersion);
});
test('final points positions use only the authorized contest cohort and remain pending with incomplete snapshots', async () => {
  setup();
  for (const [index, winner] of ['A', 'C', 'C'].entries()) {
    tables.bracket_games[index].status = 'final'; tables.bracket_games[index].winner_team_id = winner;
  }
  tables.bracket_entries.push({ ...tables.bracket_entries[0], id: 99, contest_id: 'other-group' });
  const result = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'final' });
  assert.equal(result.analysis.tournamentComplete, true);
  assert.equal(result.analysis.finalStandings.length, 3);
  assert.equal(result.analysis.finalStandings[0].entryId, 1);
  assert.equal(result.analysis.finalStandings[0].rank, 1);
  assert.ok(result.analysis.finalStandings.slice(1).every(row => row.rank === 2 && row.tied));
  tables.bracket_entries[2].rules_snapshot = null;
  const pending = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'final' });
  assert.equal(pending.analysis.finalStandings, null);
});
test('provider LIVE/final metadata alone never unlocks unauthorized entries or reveals rival facts', async () => {
  setup(); tables.bracket_contests[0].status = 'open'; tables.bracket_contests[0].lock_at = '2099-01-01';
  for (const providerStatus of ['in', 'post']) {
    tables.bracket_games[0].metadata = { providerStatus, completed: providerStatus === 'post', winner: 'A' };
    const personal = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
    assert.equal(personal.contestLock.locked, false);
    assert.equal(personal.poolState, 'pre_lock');
    assert.equal(personal.analysis.entryStates.length, 1);
    assert.equal(personal.analysis.otherEntries, null);
    assert.equal(personal.analysis.subject.pointsEarned, 0);
    assert.ok(personal.analysis.exposure.every(row => row.championEntries === null && row.rivalExposure === null));
    assert.ok('error' in await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' }));
  }
});
test('effective schedule deadline exposes only the ready authorized pool and echoes its decision', async () => {
  setup(); tables.bracket_contests[0].status = 'open'; tables.bracket_contests[0].lock_at = '2099-01-01';
  tables.bracket_games[0].scheduled_at = '2020-01-01';
  const result = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(result.contestLock.scope, 'contest');
  assert.equal(result.contestLock.locked, true);
  assert.equal(result.contestLock.status, 'open');
  assert.equal(result.contestLock.effectiveLockAt, '2020-01-01');
  assert.equal(result.poolState, 'available');
  assert.equal(result.analysis.otherEntries, 2);
  tables.bracket_entries[2].picks_snapshot = null;
  const pending = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(pending.contestLock.locked, true);
  assert.equal(pending.poolState, 'freezing');
  assert.equal(pending.analysis.otherEntries, null);
});
test('persisted game start retains the established contest-wide lock safety rule without a provider override in insights', async () => {
  setup(); tables.bracket_contests[0].status = 'open'; tables.bracket_contests[0].lock_at = '2099-01-01';
  tables.bracket_games[0].status = 'in_progress';
  const result = await getBracketGameImplications(user, 'contest1', { entryId: 1, gameId: 'left' });
  assert.equal(result.contestLock.locked, true);
  assert.equal(result.poolState, 'available');
  assert.equal(result.analysis.officialWinner, null);
  assert.equal(result.analysis.subject.pointsEarned, 0);
});
test('one captured clock controls access and pool privacy even when the request spans the deadline', async () => {
  setup(); tables.bracket_contests[0].status = 'open';
  tables.bracket_contests[0].lock_at = '2026-12-20T12:00:00.005Z';
  const RealDate = global.Date; let reads = 0;
  global.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(RealDate.parse('2026-12-20T12:00:00.000Z') + 10 * reads++); }
  };
  try {
    const result = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
    assert.equal(result.contestLock.evaluatedAt, '2026-12-20T12:00:00.000Z');
    assert.ok(result.freshness.readAt >= tables.bracket_contests[0].lock_at);
    assert.equal(result.contestLock.locked, false);
    assert.equal(result.poolState, 'pre_lock');
    assert.equal(result.analysis.otherEntries, null);
    assert.ok(result.subjects.every(subject => subject.entrantId === 'managed'));
  } finally { global.Date = RealDate; }
});

test('championship score-only corrections refresh recaps and reorder equally scoring frozen entries', async () => {
  setup();
  for (const [index, winner] of ['A', 'C', 'C'].entries()) {
    tables.bracket_games[index].status = 'final';
    tables.bracket_games[index].winner_team_id = winner;
  }
  const final = tables.bracket_games[2];
  final.round_key = 'championship';
  for (const [index, row] of tables.bracket_entries.entries()) {
    const { semi, title } = row.rules_snapshot.scoring.roundPoints;
    row.rules_snapshot = {
      scoring: { roundPoints: { semi, championship: title } },
      tiebreaker: 'closest_championship_total',
    };
    row.tiebreaker_value = [0, 52, 60][index];
  }
  const read = () => getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'final' });
  const placing = (data) => data.analysis.finalStandings.map(({ entryId, rank }) => [entryId, rank]);
  const pendingScore = await read();
  assert.deepEqual(placing(pendingScore), [[1, 1], [2, 2], [3, 2]]);
  const correctScore = (homeScore, awayScore) => {
    final.metadata = { bracket_official_result: {
      home_score: homeScore, away_score: awayScore, home_team_id: 'C', away_team_id: 'A', completed: true,
    } };
  };
  correctScore(31, 24);
  const first = await read();
  assert.deepEqual(placing(first), [[1, 1], [2, 2], [3, 3]]);
  assert.equal(first.analysis.finalStandings[0].tiebreakerDistance, 55);
  correctScore(34, 26);
  const corrected = await read();
  assert.deepEqual(placing(corrected), [[1, 1], [3, 2], [2, 3]]);
  assert.equal(corrected.game.officialWinner, first.game.officialWinner);
  assert.equal(corrected.game.officialChampionshipScore.homeScore, 34);
  assert.notEqual(corrected.freshness.resultsVersion, first.freshness.resultsVersion);
  assert.ok(!queries.includes('bracket_master_picks'));
});

test('watch selection allows frozen Group brackets after lock and keeps drafts private', async () => {
  for (const locked of [false, true]) {
    setup(locked);
    for (const row of tables.bracket_games) row.provider_event_id = null;
    tables.bracket_competition_teams = ['A', 'B', 'C', 'D'].map((id, seed) => ({
      competition_id: 1, provider_team_id: id, seed: seed + 1, display_name: id,
    }));
    const watch = await getBracketGameImplications(user, 'contest1', { watch: true });
    assert.equal(watch.subjects.some(subject => subject.entrantId !== 'managed'), locked);
    assert.equal(watch.subject.entrantId, 'managed');
    assert.ok(watch.watchGames.every(game => game.gameId !== "final"));
    assert.equal('error' in await getBracketGameImplications(user, 'contest1', { watch: true, entryId: 1 }), !locked);
    if (!locked) assert.doesNotMatch(JSON.stringify(watch.watchGames), /Josh|Jordan/);
    activeLeague = 'league2';
    assert.equal(await getBracketGameImplications(user, 'contest1', { watch: true }), null);
  }
});

test('Watch leaves ordinary picks and unresolved matchups off the list before lock', async () => {
  setup(false);
  for (const row of tables.bracket_games) row.provider_event_id = null;
  tables.bracket_competition_teams = ['A', 'B', 'C', 'D'].map((id, seed) => ({
    competition_id: 1, provider_team_id: id, seed: seed + 1, display_name: id,
  }));
  const read = () => getBracketGameImplications(user, 'contest1', { watch: true });
  assert.deepEqual((await read()).watchGames, []);
  tables.bracket_master_picks.push({ master_bracket_id: 'm2', competition_id: 1, game_id: 3, picked_team_id: 'B' });
  const { watchGames } = await read();
  assert.deepEqual(watchGames.map(game => game.gameId), ['left']);
  assert.match(watchGames[0].headline, /championship pick/i);
  assert.match(watchGames[0].explanation, /possible points.*in later rounds/);
  assert.doesNotMatch(JSON.stringify(watchGames), /Josh|Jordan/);
});

test('one official final advances the matchup, removes the Watch card and exposes pending scoring', async () => {
  setup();
  for (const row of tables.bracket_games) row.provider_event_id = null;
  tables.bracket_competition_teams = ['A', 'B', 'C', 'D'].map((id, seed) => ({
    competition_id: 1, provider_team_id: id, seed: seed + 1, display_name: id,
  }));
  const before = await getBracketGameImplications(user, 'contest1', { watch: true });
  assert.ok(before.watchGames.some(game => game.gameId === 'left'));
  Object.assign(tables.bracket_games[0], { status: 'final', winner_team_id: 'A', metadata: {} });
  const finished = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
  assert.equal(finished.game.scoringPending, true);
  assert.equal(finished.game.officialWinner, 'A');
  const next = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'final' });
  assert.ok(next.analysis.participants.includes('A'));
  assert.ok(!(await getBracketGameImplications(user, 'contest1', { watch: true })).watchGames.some(game => game.gameId === 'left'));
  tables.bracket_games[0].metadata.bracket_scoring_synced_winner = 'A';
  const scored = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
  assert.equal(scored.game.scoringPending, false);
  assert.notEqual(scored.freshness.resultsVersion, finished.freshness.resultsVersion);
});

test('narrative school names preserve campus qualifiers and possible points include both rounds', () => {
  const { implicationTeamName, possiblePoints } = require('../lib/bracket/implicationCopy.ts');
  const names = {
    2633: 'Tennessee Volunteers', 61: 'Georgia Bulldogs', 87: 'Notre Dame Fighting Irish',
    2390: 'Miami Hurricanes', 193: 'Miami (OH) RedHawks', 145: 'Ole Miss Rebels',
    9999: 'Unknown School', 'sim-team-1': 'River Rebels',
  };
  assert.deepEqual(Object.keys(names).map(id => implicationTeamName(names, id)),
    Object.values(names).map((name) => ({
      'Tennessee Volunteers': 'Tennessee', 'Georgia Bulldogs': 'Georgia',
      'Notre Dame Fighting Irish': 'Notre Dame', 'Miami Hurricanes': 'Miami',
      'Miami (OH) RedHawks': 'Miami (OH)', 'Ole Miss Rebels': 'Ole Miss',
    })[name] ?? name));
  assert.equal(possiblePoints(10, 60), '70 possible points (10 in this game and 60 in later rounds)');
  assert.equal(possiblePoints(0, 1), '1 possible point in later rounds');
});

test('Insights exposes only authorized drafts before lock and waits for complete Group snapshots', async () => {
  setup(false);
  const participant = await getBracketGameImplications(user, 'contest1', { overview: 'participant' });
  assert.equal(participant.subject.isManagedByViewer, true);
  assert.deepEqual([...new Set(participant.subjects.map(subject => subject.entrantId))], ['managed']);
  assert.equal(participant.overview.competition, null);
  assert.deepEqual(participant.overview.participant.guide, []);
  assert.ok(participant.overview.participant.guide.every(game => game.preferred === null));
  assert.ok('error' in await getBracketGameImplications(user, 'contest1', { overview: 'participant', entryId: 1 }));
  const early = await getBracketGameImplications(user, 'contest1', { overview: 'competition' });
  assert.equal(early.poolState, 'pre_lock');
  assert.equal(early.overview, undefined);

  setup(true);
  const group = await getBracketGameImplications(user, 'contest1', { overview: 'competition' });
  assert.equal(group.subject, null);
  assert.equal(group.overview.competition.total, 3);
  assert.equal(group.overview.participant, null);
  const rival = await getBracketGameImplications(user, 'contest1', { overview: 'participant', entryId: 1 });
  assert.equal(rival.overview.participant.maximumPossible, 23);
  tables.bracket_entries[0].picks_snapshot = null;
  const waiting = await getBracketGameImplications(user, 'contest1', { overview: 'competition' });
  assert.equal(waiting.poolState, 'freezing');
  assert.equal(waiting.overview, undefined);
  activeLeague = 'league2';
  assert.equal(await getBracketGameImplications(user, 'contest1', { overview: 'competition' }), null);
});

test("Chance to Win uses one authorized frozen cohort across Insights and Game Center, without fetching before lock", async () => {
  const originalFetch = global.fetch, originalKey = process.env.CFBD_API_KEY;
  let providerCalls = 0;
  probabilityProviderFixture = true;
  process.env.CFBD_API_KEY = 'isolated-fixture-key';
  global.fetch = async (url, options) => {
    providerCalls++;
    assert.equal(options.headers.Authorization, 'Bearer isolated-fixture-key');
    const endpoint = new URL(url).pathname;
    const directory = [1, 2, 3, 4].map((id) => ({ id, school: String.fromCharCode(64 + id) }));
    const data = endpoint === '/teams/fbs' ? directory : endpoint === '/ratings/elo' ?
      directory.map((row) => ({ team: row.school, elo: 1800 - row.id * 40 })) :
      [{ id: 1, completed: true, homeId: 1, awayId: 2, homePoints: 34, awayPoints: 17, homeClassification: 'fbs', awayClassification: 'fbs', startDate: '2025-11-01' },
        { id: 2, completed: true, homeId: 3, awayId: 4, homePoints: 31, awayPoints: 24, homeClassification: 'fbs', awayClassification: 'fbs', startDate: '2025-11-01' }];
    return { ok: true, json: async () => data };
  };
  try {
    setup(false);
    await getBracketGameImplications(user, 'contest1', { overview: 'competition' });
    assert.equal(providerCalls, 0);
    setup();
    tables.bracket_entries[2].picks_snapshot = null;
    await getBracketGameImplications(user, 'contest1', { overview: 'competition' });
    assert.equal(providerCalls, 0);
    setup();
    tables.bracket_competitions[0].season = 2026;
    tables.bracket_competition_teams = [1,2,3,4].map(id => ({ competition_id: 1, provider_team_id: String(id), display_name: String.fromCharCode(64+id), seed: id }));
    for (const game of tables.bracket_games) {
      game.round_key = game.round_key === 'title' ? 'championship' : 'semifinal';
      for (const field of ['source_a_team_id','source_b_team_id']) if (game[field]) game[field] = String(game[field].charCodeAt(0)-64);
    }
    for (const row of tables.bracket_entries) {
      row.picks_snapshot = Object.fromEntries(Object.entries(row.picks_snapshot).map(([game, id]) => [game, String(id.charCodeAt(0)-64)]));
      const prior = row.rules_snapshot.scoring.roundPoints;
      row.rules_snapshot = { scoring: { roundPoints: { semifinal: prior.semi, championship: prior.title } }, tiebreaker: 'closest_championship_total' };
      row.tiebreaker_value = [45, 55, 65][row.id - 1];
    }
    const competition = await getBracketGameImplications(user, 'contest1', { overview: 'competition' });
    const participant = await getBracketGameImplications(user, 'contest1', { overview: 'participant', entryId: 2 });
    const game = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
    assert.equal(competition.probability.forecast.status, 'available');
    assert.equal(competition.probability.defaultEntryId, 2);
    assert.deepEqual(competition.probability.forecast.entries, participant.probability.forecast.entries);
    assert.deepEqual(competition.probability.forecast.entries, game.probability.forecast.entries);
    assert.equal(competition.probability.forecast.observedAt, game.probability.forecast.observedAt);
    assert.equal(providerCalls, 3);
    assert.equal(game.probability.forecast.conditional.length, 1);
    // If the provider/cache is unavailable after deployment, the normal
    // authorized read path can still use a valid recent history input.
    const archived = {
      sport: "college_football", season: 2026, modelVersion: "cfbd-elo-2026-12-v1",
      observedAt: competition.probability.forecast.observedAt,
      teams: Object.fromEntries([1,2,3,4].map(id => [String(id), {
        elo: 1800-id*40, scored: id===1?34:id===2?17:id===3?31:24,
        allowed: id===1?17:id===2?34:id===3?24:31, games: 1,
      }])),
    };
    tables.bracket_probability_history = [{ contest_id: "contest1", rating_inputs: archived }];
    probabilityProviderFixture = false;
    const recovered = await getBracketGameImplications(user, "contest1", { overview: "competition" });
    assert.equal(recovered.probability.forecast.status, "available");
    assert.deepEqual(recovered.probability.forecast.entries, competition.probability.forecast.entries);
    assert.equal(providerCalls, 3);
    probabilityProviderFixture = true;
    tables.bracket_probability_history = [];
    assert.equal(game.probability.participants.length, 3);
    assert.ok(!JSON.stringify(game.probability).includes('isolated-fixture-key'));
    Object.assign(tables.bracket_games[0], { status: 'final', winner_team_id: '1' });
    const official = await getBracketGameImplications(user, 'contest1', { entryId: 2, gameId: 'left' });
    assert.equal(official.probability.forecast.conditional.length, 0);
    assert.equal(official.probability.forecast.paths, 4);
    activeLeague = 'league2';
    const calls = providerCalls;
    assert.equal(await getBracketGameImplications(user, 'contest1', { overview: 'competition' }), null);
    assert.equal(providerCalls, calls);
  } finally {
    global.fetch = originalFetch;
    probabilityProviderFixture = false;
    if (originalKey === undefined) delete process.env.CFBD_API_KEY;
    else process.env.CFBD_API_KEY = originalKey;
  }
});

function setupAssistant(locked = true) {
  setup(locked);
  assistantUser = user;
  tables.bracket_competition_teams = ["A", "B", "C", "D"].map((id, seed) => ({
    competition_id: 1, provider_team_id: id, display_name: id, abbreviation: id, seed: seed + 1,
  }));
}

test("assistant read-only loader denies unauthenticated, disabled and other-Group access", async () => {
  setupAssistant();
  assistantUser = null;
  assert.equal((await loadBracketAssistantTools("contest1")).status, "unauthenticated");
  assert.equal(queries.length, 0);
  assistantUser = user;
  enabled = false;
  assert.equal((await loadBracketAssistantTools("contest1")).status, "not_found");
  assert.equal(queries.length, 0);
  enabled = true;
  assert.equal((await loadBracketAssistantTools("other-group")).status, "not_found");
  assert.ok(!queries.includes("bracket_entries"));
});

test("assistant uses only owned or managed existing masters before lock, and never creates a draft", async () => {
  setupAssistant(false);
  const result = await loadBracketAssistantTools("contest1", { entryId: 1, game: "left" });
  assert.equal(result.status, "available");
  assert.deepEqual(result.tools.participants.map(row => row.ref), ["entry:2", "entry:3"]);
  assert.equal(result.tools.run({ tool: "bracket_outlook", participant: "Josh" }).status, "clarification_required");
  assert.equal(result.linkFor("entry:1", "bracket"), null);
  assert.equal(result.linkFor("entry:2", "bracket"), "/bracket-challenge/contest1/bracket?entrantId=managed&bracket=1");
  assert.equal(result.linkFor("entry:2", "game", "foreign"), null);
  assert.equal(result.tools.run({ tool: "bracket_outlook", participant: "this bracket" }).options.length, 0);
  assert.equal(result.tools.run({ tool: "find_picks" }).data.games[0].picks[0].bracket.ref, "entry:2");
  assert.equal(tables.bracket_master_brackets.length, 3);
  assert.equal(await result.verifyCurrent(), true);
  tables.bracket_contests[0].status = "locked";
  assert.equal(await result.verifyCurrent(), false);
});

test("assistant uses frozen Group picks, fails closed for pending snapshots, and detects changed authorization or results", async () => {
  setupAssistant();
  const result = await loadBracketAssistantTools("contest1", { entryId: 1, game: "left" });
  assert.equal(result.status, "available");
  assert.equal(result.tools.participants.length, 3);
  assert.equal(result.tools.run({ tool: "bracket_outlook", participant: "this bracket" }).data.bracket.name, "Josh");
  assert.ok(!queries.includes("bracket_master_picks"));
  assert.equal(result.linkFor("entry:1", "game", "left"), "/bracket-challenge/contest1/live?entryId=1&gameId=left&tab=implications");
  assert.equal(await result.verifyCurrent(), true);
  tables.bracket_games[0].status = "final";
  tables.bracket_games[0].winner_team_id = "A";
  assert.equal(await result.verifyCurrent(), false);
  setupAssistant();
  tables.bracket_entries[2].picks_snapshot = null;
  const pending = await loadBracketAssistantTools("contest1");
  assert.equal(pending.status, "available");
  assert.equal(pending.tools.participants.length, 0);
  assert.equal(pending.tools.run({ tool: "find_picks" }).reason, "snapshot_pending");
  activeLeague = "league2";
  assert.equal(await pending.verifyCurrent(), false);
});
