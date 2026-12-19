/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { analyzeCompetitionProbability } = require("../lib/bracket/competitionProbability.ts");
const { probabilityModelVersion, probabilityMaxAgeMs, matchupProbability, championshipScoreDistribution, cfpMatchupVenue } = require("../lib/bracket/probabilityModel.ts");
const { rankBracketEntries } = require("../lib/bracket/ranking.ts");
const { scoreBracket } = require("../lib/bracket/scoring.ts");
const { resolveBracketGame } = require("../lib/bracket/topology.ts");
const { analyzeCompetitionScenarios } = require("../lib/bracket/competitionScenarios.ts");
const sim = require("../lib/bracket/simulation.ts");

const now = Date.parse("2026-12-19T18:00:00Z");
const seeds = Object.fromEntries(sim.simulationTeams.map(t => [t.providerTeamId, t.seed]));
const snapshot = { sport: "college_football", season: 2026, observedAt: new Date(now).toISOString(), modelVersion: probabilityModelVersion,
  teams: Object.fromEntries(sim.simulationTeams.map(t => [t.providerTeamId, { elo: 1900 - 45 * t.seed, scored: 12 * (39 - t.seed), allowed: 12 * (18 + t.seed), games: 12 }])) };
const team = seed => `sim-team-${seed}`;
const venue = (game, teams) => cfpMatchupVenue(game, teams, seeds);
const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
const run = (state, extras = {}) => analyzeCompetitionProbability({
  topology: sim.simulationTopology, entries: sim.simulationEntriesFor(state), results: state.results,
  poolState: "available", snapshot, venue, now, conditionalGameIds: ["r1-1", "champ"], ...extras,
});
const shares = result => result.entries.reduce((total, row) => total + row.expectedShare, 0);

test("calibrated venue model is complementary and smooth score support includes tiny tails", () => {
  const a = team(1), b = team(2);
  for (const sport of ["college_football", "mens_college_basketball"]) {
    const s = { ...snapshot, sport, teams: { ...snapshot.teams, [b]: snapshot.teams[a] } };
    near(matchupProbability(s, [a, b], { kind: "neutral" }), 0.5);
    near(matchupProbability(s, [a, b], { kind: "home", teamId: a }), sport === "college_football" ? 0.5914 : 0.6639, 0.001);
    near(matchupProbability(s, [a, b], { kind: "home", teamId: a }) + matchupProbability(s, [b, a], { kind: "home", teamId: a }), 1);
    const d = championshipScoreDistribution(s, [a, b]);
    near(d.mass(1, Infinity), 1);
    near(d.mass(1, 50) + d.mass(51, 999) + d.mass(1000, Infinity), 1);
    assert.ok(d.mass(999, 999) > 0);
  }
  assert.equal(matchupProbability(snapshot, [a, "missing"], { kind: "neutral" }), null);
  assert.equal(matchupProbability(snapshot, [a, b], undefined), null);
});

test("exact weighted tournament matches independent brute force canonical scoring, including partial entries", () => {
  const state = sim.loadSimulationPreset("probability-start").state;
  const entries = sim.simulationEntriesFor(state);
  entries[0].picks = { "r1-1": team(8) };
  entries[0].rules = { ...entries[0].rules, first_round: 7 };
  const result = run(state, { entries });
  assert.equal(result.status, "available");
  assert.equal(result.paths, 2048);
  near(shares(result), 1);
  const results = {}, counts = entries.map(() => ({ outright: 0, shared: 0, expectedShare: 0 }));
  const games = sim.simulationTopology.games;
  function visit(index, weight) {
    if (index === games.length) {
      const scored = entries.map(e => ({ ...e, points: scoreBracket(sim.simulationTopology, e.picks, results, e.rules).pointsEarned }));
      const champ = resolveBracketGame(sim.simulationTopology, "champ", results).teamIds;
      const distribution = championshipScoreDistribution(snapshot, champ);
      // Independent integer enumeration; all predictions <= 68, so total 100
      // and above rank identically. Use exact tail mass.
      for (let total = 1; total <= 100; total++) {
        const first = rankBracketEntries(scored, total, e => ({ points: e.points, frozenPrediction: e.frozenPrediction, rules: e.rulesSnapshot }), (a,b) => a.id - b.id).filter(r => r.rank === 1);
        const mass = weight * distribution.mass(total, total === 100 ? Infinity : total);
        for (const { row } of first) {
          const c = counts[entries.findIndex(e => e.id === row.id)];
          c[first.length === 1 ? "outright" : "shared"] += mass;
          c.expectedShare += mass / first.length;
        }
      }
      return;
    }
    const game = games[index], teams = resolveBracketGame(sim.simulationTopology, game.id, results).teamIds;
    const p = matchupProbability(snapshot, teams, venue(game, teams));
    for (const [i, winner] of teams.entries()) { results[game.id] = winner; visit(index + 1, weight * (i ? 1 - p : p)); }
    delete results[game.id];
  }
  visit(0, 1);
  for (const [i, row] of result.entries.entries()) for (const key of ["outright", "shared", "expectedShare"]) near(row[key], counts[i][key]);
});

test("conditioning on official winner reproduces the prior conditional outlook; live state cannot change it", () => {
  const state = sim.loadSimulationPreset("probability-start").state;
  const before = run(state);
  const conditional = before.conditional[0];
  near(conditional.outcomes.reduce((sum, row) => sum + row.probability, 0), 1);
  for (const branch of conditional.outcomes) {
    const after = run(sim.transitionSimulation(state, conditional.gameId, "official_final", branch.teamId));
    for (const entry of after.entries) near(entry.expectedShare, branch.entries.find(row => row.entryId === entry.entryId).expectedShare);
    assert.equal(after.paths, 1024);
  }
  for (const phase of ["live", "provider_final"]) assert.deepEqual(run(sim.transitionSimulation(state, "r1-1", phase, team(8))), before);
  for (const row of before.entries) near(row.expectedShare, conditional.outcomes.reduce((sum, b) => sum + b.probability * b.entries.find(e => e.entryId === row.entryId).expectedShare, 0));
});

test("shared wins, missing and zero predictions, and official score corrections use canonical ranking", () => {
  const fixture = sim.loadSimulationPreset("probability-shared");
  const result = run(fixture.state);
  assert.equal(result.status, "available");
  near(shares(result), 1);
  assert.equal(result.entries[0].outright, 0);
  assert.ok(result.entries[0].shared > 0);
  near(result.entries[0].shared, result.entries[1].shared);
  assert.ok(result.entries[0].expectedShare < result.entries[0].shared / 2); // At total 59, all three valid predictors tie.
  near(result.entries[0].expectedShare, result.entries[1].expectedShare);
  assert.equal(result.entries[3].expectedShare, 0);
  const finals = sim.transitionSimulation(fixture.state, "champ", "official_final", team(2));
  assert.deepEqual(run(finals, { officialTotal: null }), { status: "unavailable", reason: "pending_official_score" });
  const tied = run(finals, { officialTotal: 59, snapshot: null });
  assert.deepEqual(tied.entries.map(e => e.expectedShare), [1/3, 1/3, 1/3, 0]);
  const corrected = run(finals, { officialTotal: 68, snapshot: null });
  assert.equal(corrected.entries[2].outright, 1);
  const entries = sim.simulationEntriesFor(fixture.state).map((entry, index) => ({ ...entry, frozenPrediction: [0, 2, 999, null][index] }));
  const unusual = run(fixture.state, { entries });
  assert.ok(unusual.entries[0].shared > 0);
  assert.ok(unusual.entries[2].outright > 0 && unusual.entries[2].outright < 0.000001);
  assert.equal(unusual.entries[3].firstOrShared, 0);
  const exact = analyzeCompetitionScenarios({ topology: sim.simulationTopology, results: fixture.state.results, entries, subjectId: 1, gameId: "champ" });
  assert.equal(exact.current.entries[2].eliminated, false);
  assert.equal(exact.current.entries[3].eliminated, true);
});

test("privacy, unavailable inputs, stale data, and mathematical elimination are separate", () => {
  const fixture = sim.loadSimulationPreset("exact-champion-out");
  for (const [poolState, reason] of [["pre_lock","pre_lock"],["freezing","snapshot_pending"]]) assert.deepEqual(run(fixture.state, { poolState }), { status: "unavailable", reason });
  assert.deepEqual(run(fixture.state, { snapshot: null }), { status: "unavailable", reason: "missing_ratings" });
  assert.deepEqual(run(fixture.state, { snapshot: { ...snapshot, observedAt: new Date(now - probabilityMaxAgeMs - 1).toISOString() } }), { status: "unavailable", reason: "stale_ratings" });
  const initial = sim.loadSimulationPreset("probability-start").state;
  const missingTeam = { ...snapshot, teams: { ...snapshot.teams } };
  delete missingTeam.teams[team(9)];
  assert.deepEqual(run(initial, { snapshot: missingTeam }), { status: "unavailable", reason: "missing_ratings" });
  const eliminatedTeam = sim.transitionSimulation(initial, "r1-1", "official_final", team(8));
  assert.equal(run(eliminatedTeam, { snapshot: missingTeam }).status, "available");
  const tie = sim.loadSimulationPreset("probability-shared").state;
  const noScores = { ...snapshot, teams: Object.fromEntries(Object.entries(snapshot.teams).map(([id, rating]) => [id, { ...rating, games: 0 }])) };
  assert.deepEqual(run(tie, { snapshot: noScores }), { status: "unavailable", reason: "missing_score_model" });
  const result = run(fixture.state);
  const exact = analyzeCompetitionScenarios({ topology: sim.simulationTopology, results: fixture.state.results, entries: sim.simulationEntriesFor(fixture.state), subjectId: 1, gameId: fixture.gameId });
  for (const row of exact.current.entries) if (row.eliminated) assert.equal(result.entries.find(e => e.entryId === row.entryId).firstOrShared, 0);
  const multi = run(sim.loadSimulationPreset("exact-multiple").state);
  assert.equal(multi.entries.length, 5);
  near(shares(multi), 1);
  const isolated = run(sim.loadSimulationPreset("exact-multiple").state, { entries: sim.simulationEntriesFor(sim.loadSimulationPreset("exact-multiple").state).slice(0, 1) });
  assert.deepEqual(isolated.entries.map(e => [e.entryId, e.expectedShare]), [[1, 1]]);
  const hidden = sim.simulationProbability(fixture.state, fixture.gameId, true);
  assert.deepEqual(hidden.entrants, []);
  assert.equal(hidden.mathematical, null);
});

test("probability history records legal transitions and corrections, with no live or pre-lock history exposure", () => {
  const { probabilityGameChange, probabilityHistoryMovers, comparableProbabilityPoints } = require("../lib/bracket/probabilityHistory.ts");
  const initial = sim.loadSimulationPreset("probability-history").state;
  const history = sim.simulationInsights(initial, 1, false, "competition").probability.history;
  assert.equal(history.length, 6);
  assert.equal(history[0].entries.length, 11);
  assert.equal(Object.keys(history[0].resultState).length, 0);
  for (const point of history) near(point.entries.reduce((sum, entry) => sum + entry.expectedShare, 0), 1);
  assert.ok(comparableProbabilityPoints(history[0],history[1]));
  assert.ok(probabilityHistoryMovers(history).length === 11);
  assert.ok(probabilityGameChange(history,"r1-1",1));
  const corrected = sim.transitionSimulation(initial,"r1-1","official_final",team(8));
  const updated = sim.simulationInsights(corrected,1,false,"competition").probability.history;
  assert.equal(updated.length,7);
  assert.equal(updated.at(-1).resultState["qf-1"],undefined);
  assert.equal(probabilityGameChange(updated,"r1-1",1),null);
  const live = sim.transitionSimulation(corrected,"qf-2","live",team(4));
  assert.equal(sim.simulationInsights(live,1,false,"competition").probability.history.length,7);
  assert.equal(sim.simulationInsights(live,1,true,"competition").probability,undefined);
  assert.equal(sim.simulationInsights(live,1,false,"competition","stale").probability.history.length,7);
});

test("Games to Watch uses conditional probability swings only after lock and falls back on stale estimates", () => {
  const state = sim.loadSimulationPreset("probability-eleven").state;
  const current = sim.simulationWatch(state, 6, false).games;
  assert.ok(current.length <= 3);
  assert.ok(current.some(game => game.gameId === "r1-2" && game.explanation.includes("estimated") && game.explanation.includes("chance of 1st")));
  for (const games of [sim.simulationWatch(state,6,true).games, sim.simulationWatch(state,6,false,"stale").games])
    assert.ok(games.every(game => !game.explanation.includes("estimated")));
  assert.ok(current.every(game => game.gameId.startsWith("r1-")));
});
