/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const test = require("node:test");
require.extensions[".ts"] = (module, filename) => {
  const source = require("node:fs").readFileSync(filename, "utf8");
  module._compile(require("typescript").transpile(source, { module: 1, target: 9 }), filename);
};
const { officialChampionshipTotal, rankBracketEntries, closestChampionshipTotal } = require("../lib/bracket/ranking.ts");
const { deriveBracketProfile } = require("../lib/bracket/profile.ts");

const rules = {
  scoring: { roundPoints: { championship: 80 } },
  tiebreaker: closestChampionshipTotal,
};
const championship = (home = 30, away = 25) => ({
  id: 1, competitionId: 1, gameKey: "champ", roundKey: "championship", roundOrder: 1, gameOrder: 1,
  sourceATeamId: "a", sourceAGameId: null, sourceBTeamId: "b", sourceBGameId: null, status: "final", winnerTeamId: "a",
  metadata: { bracket_official_result: { home_score: home, away_score: away, home_team_id: "a", away_team_id: "b", completed: true } },
});
const entry = (id, points, frozenPrediction, snapshot = rules) => ({ id, points, frozenPrediction, rules: snapshot });
const ranks = (entries, game) => rankBracketEntries(entries, officialChampionshipTotal([game]), (row) => row,
  (a, b) => a.id - b.id).map(({ row, rank }) => [row.id, rank]);

test("bracket points take precedence, then closest prediction, with equal distances tied", () => {
  const entries = [entry(1, 100, 60), entry(2, 100, 52), entry(3, 100, 58), entry(4, 101, null), entry(5, 99, 55)];
  assert.deepEqual(ranks(entries, championship()), [[4, 1], [2, 2], [3, 2], [1, 4], [5, 5]]);
});

test("zero is valid, missing predictions share a rank, and unchanged competitions rank by points", () => {
  const entries = [entry(1, 100, null), entry(2, 100, 0), entry(3, 100, undefined), entry(4, 100, -1), entry(5, 100, 55, {})];
  assert.deepEqual(ranks(entries, championship()), [[2, 1], [1, 2], [3, 2], [4, 2], [5, 2]]);
  assert.deepEqual(ranks(entries.map((row) => ({ ...row, rules: {} })), championship()), entries.map(({ id }) => [id, 1]));
});

test("live, missing, invalid, or winner-inconsistent official scores keep points ranks shared", () => {
  const entries = [entry(1, 100, 60), entry(2, 100, 52)];
  for (const game of [{ ...championship(), status: "in_progress" }, championship(30, null), championship(30, "25"),
    championship(30, -1), championship(30, 30), championship(20, 25), { ...championship(), metadata: {} }]) {
    assert.deepEqual(ranks(entries, game), [[1, 1], [2, 1]]);
  }
});

test("a corrected official score reranks both consumers from frozen predictions within each Group", () => {
  const entries = [entry(1, 80, 52), entry(2, 80, 60), entry(3, 80, 55)];
  const profileEntries = entries.map((row) => ({
    ...row, entrantId: row.id === 2 ? "mine" : "other", contestId: row.id === 3 ? "other-group" : "active-group",
    competitionId: 1, competitionStatus: "final", contestStatus: "final", rulesSnapshot: row.rules,
    picks: { champ: "a" }, lockedAt: "2026-12-19", masterPrediction: 55,
  }));
  for (const [game, expected] of [[championship(30, 25), 2], [championship(35, 25), 1]]) {
    const leaderboard = ranks(entries.slice(0, 2), game);
    const [finish] = deriveBracketProfile(profileEntries, [game], "mine").history;
    assert.equal(leaderboard.find(([id]) => id === 2)[1], expected);
    assert.equal(finish.rank, expected);
    assert.equal(finish.entrantCount, 2);
  }
});
