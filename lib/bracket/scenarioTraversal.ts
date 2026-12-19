import { pointsForRound } from "./scoring";
import type { BracketGame, BracketResults } from "./types";
import type { ScenarioEntry } from "./competitionScenarios";

export type MatchupWeight = (game: BracketGame, teams: readonly [string, string]) => number | null;
export type ScenarioLeaf = {
  winners: readonly string[];
  matchups: readonly (readonly [string, string])[];
  scores: Float64Array;
  weight: number | null;
};

/** Shared legal-winner traversal. The leaf arrays are reused; callers consume them synchronously. */
export function visitBracketPaths(
  games: BracketGame[],
  results: BracketResults,
  entries: ScenarioEntry[],
  record: (leaf: ScenarioLeaf) => void,
  matchupWeight?: MatchupWeight,
) {
  const indexes = new Map(games.map(({ id }, index) => [id, index]));
  const sources = games.map(({ sources }) => sources.map((source) =>
    source.type === "team" ? source.teamId : indexes.get(source.gameId)!));
  const awards = games.map((game) => {
    const byWinner = new Map<string, Array<{ index: number; points: number }>>();
    entries.forEach((entry, index) => {
      const points = pointsForRound(game.roundKey, entry.rules);
      const pick = entry.picks[game.id];
      if (!pick || points === 0) return;
      const list = byWinner.get(pick) ?? [];
      list.push({ index, points });
      byWinner.set(pick, list);
    });
    return byWinner;
  });
  const winners: string[] = [];
  const matchups: [string, string][] = [];
  const scores = new Float64Array(entries.length);
  const priorScores = games.map(() => new Float64Array(entries.length));

  function visit(index: number, weight: number | null) {
    if (index === games.length) {
      record({ winners, matchups, scores, weight });
      return;
    }
    const teams = sources[index].map((source) => typeof source === "number" ? winners[source] : source) as [string, string];
    matchups[index] = teams;
    const official = results[games[index].id];
    const probability = !official && matchupWeight ? matchupWeight(games[index], teams) : null;
    for (const winner of official ? [official] : teams) {
      if (!teams.includes(winner)) continue;
      winners[index] = winner;
      const points = awards[index].get(winner) ?? [];
      const prior = priorScores[index];
      for (const value of points) {
        prior[value.index] = scores[value.index];
        scores[value.index] += value.points;
      }
      const nextWeight = official || !matchupWeight ? weight :
        weight === null || probability === null ? null : weight * (winner === teams[0] ? probability : 1 - probability);
      visit(index + 1, nextWeight);
      for (const value of points) scores[value.index] = prior[value.index];
    }
  }
  visit(0, 1);
}
