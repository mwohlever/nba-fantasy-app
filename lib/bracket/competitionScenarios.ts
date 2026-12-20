import { isBracketScore, rankBracketEntries, usesChampionshipTiebreaker } from "./ranking";
import { validateBracketResults } from "./scoring";
import { visitBracketPaths, type ScenarioLeaf } from "./scenarioTraversal";
import { eliminationEvidence } from "./competitionExplanation";
import { orderedBracketGames, resolveBracketGame, validateBracketPicks } from "./topology";
import type { BracketPicks, BracketResults, BracketScoringRules, BracketTopology } from "./types";

export type ScenarioEntry = {
  id: number;
  picks: BracketPicks;
  rules: BracketScoringRules;
  rulesSnapshot?: Record<string, unknown> | null;
  frozenPrediction?: number | null;
};

function emptyStanding() {
  return {
    bestRank: Infinity, worstRank: 0,
    minimumPointsBehindFirst: Infinity,
    guaranteedAhead: null as number[] | null,
    canFinishFirstOnPoints: false, canWinOutrightOnPoints: false,
    clinchedShareOnPoints: true, clinchedOutrightOnPoints: true,
    canFinishFirst: false, canWinOutright: false, clinchedShare: true, clinchedOutright: true,
    tiebreakerCanDecideFirst: false,
    clinchedOutrightWithRecordedScore: true,
    exampleFirstOnPoints: null as BracketResults | null,
    exampleFirstFinish: null as { winners: BracketResults; soleWinnerPossible: boolean; tiedOnPoints: boolean; requiresFavorableTiebreaker: boolean; scoreCanChangeSoleWinner: boolean } | null,
    necessaryWinners: null as Record<string, string> | null,
    necessaryRemainingWinners: null as Record<string, string> | null,
  };
}

function newSummary(entries: ScenarioEntry[]) {
  return {
    paths: 0,
    entries: entries.map((entry) => ({ entryId: entry.id, ...emptyStanding() })),
    headToHead: entries.map((entry) => ({
      entryId: entry.id, canLead: false, canTie: false, canTrail: false, minMargin: Infinity, maxMargin: -Infinity,
    })),
  };
}

/** Conditional score evidence follows the same model as official ranking. With integer predictions,
 * only nearest-prediction boundaries and their neighbors can change the winning set.
 * A positive combined total is required for a non-tied final. */
function firstPlacePossibilities(leaders: number[], entries: ScenarioEntry[], officialTotal: number | null) {
  const prediction = (entry: ScenarioEntry) => usesChampionshipTiebreaker(entry.rulesSnapshot) &&
    isBracketScore(entry.frozenPrediction) && entry.frozenPrediction <= 999 ? entry.frozenPrediction : null;
  const predictions = [...new Set(leaders.map((index) => prediction(entries[index])).filter((value): value is number => value !== null))]
    .sort((a, b) => a - b);
  const totals = new Set<number | null>([officialTotal]);
  if (officialTotal === null && predictions.length) {
    totals.delete(null);
    totals.add(1);
    totals.add(1000);
    for (let i = 1; i < predictions.length; i++) {
      const midpoint = (predictions[i - 1] + predictions[i]) / 2;
      for (const total of [Math.ceil(midpoint) - 1, midpoint, Math.floor(midpoint) + 1]) {
        if (total >= 1 && Number.isInteger(total)) totals.add(total);
      }
    }
  }

  const first = new Set<number>();
  const outright = new Set<number>();
  let alwaysFirst = new Set(leaders);
  let alwaysOutright = new Set(leaders);
  for (const total of totals) {
    const winners = rankBracketEntries(leaders, total,
      (index) => ({ points: 0, frozenPrediction: entries[index].frozenPrediction, rules: entries[index].rulesSnapshot }),
      (a, b) => a - b).filter((row) => row.rank === 1).map((row) => row.row);
    const tied = new Set(winners);
    for (const index of tied) first.add(index);
    if (winners.length === 1) outright.add(winners[0]);
    alwaysFirst = new Set([...alwaysFirst].filter((index) => tied.has(index)));
    alwaysOutright = new Set([...alwaysOutright].filter((index) => winners.length === 1 && tied.has(index)));
  }
  return { first, outright, alwaysFirst, alwaysOutright };
}

type ScenarioInput = {
  topology: BracketTopology;
  results: BracketResults;
  entries: ScenarioEntry[];
  subjectId: number;
  gameId: string;
  officialTotal?: number | null;
  maxRemainingGames?: number;
};

function calculate(input: Omit<ScenarioInput, "gameId">, gameIds: string[]) {
  const { topology, entries, results } = input;
  validateBracketResults(topology, results);
  const games = orderedBracketGames(topology);
  if (games.filter(({ id }) => !results[id]).length > (input.maxRemainingGames ?? 11)) return null;
  const selected = games.flatMap(({ id }, index) => gameIds.includes(id) ? [index] : []);
  const subject = entries.findIndex(({ id }) => id === input.subjectId);
  if (!selected.length || subject < 0) return null;

  const entryIndexes = new Map(entries.map((entry, index) => [entry.id, index]));
  const initial = games.map(({ id }) => results[id] ?? null);
  const order = entries.map((_, index) => index);
  const ranks = new Int32Array(entries.length);
  // Score evidence is only usable on a fully official path.
  const total = initial.every(Boolean) ? input.officialTotal ?? null : null;
  const cache = new Map<string, ReturnType<typeof firstPlacePossibilities>>();
  const overall = newSummary(entries);
  const remaining = games.flatMap((game, index) => !results[game.id] ? [index] : []);
  const confirmedRemaining = games.flatMap((game, index) => !results[game.id] && resolveBracketGame(topology, game.id, results).teamIds.every(Boolean) ? [index] : []);
  const byGame = new Map(selected.map((index) => [index, new Map<string, ReturnType<typeof newSummary>>() ]));

  function record(summary: ReturnType<typeof newSummary>, leaders: number[], final: ReturnType<typeof firstPlacePossibilities>, { scores, winners }: ScenarioLeaf) {
    summary.paths++;
    let example: BracketResults | undefined;
    summary.entries.forEach((row, index) => {
      const rank = ranks[index];
      const outright = rank === 1 && leaders.length === 1;
      row.minimumPointsBehindFirst = Math.min(row.minimumPointsBehindFirst, scores[leaders[0]] - scores[index]);
      row.guaranteedAhead = (row.guaranteedAhead ?? entries.map((entry) => entry.id)).filter((id) => scores[entryIndexes.get(id)!] > scores[index]);
      row.bestRank = Math.min(row.bestRank, rank);
      row.worstRank = Math.max(row.worstRank, rank);
      row.canFinishFirstOnPoints ||= rank === 1;
      row.canWinOutrightOnPoints ||= outright;
      row.clinchedShareOnPoints &&= rank === 1;
      row.clinchedOutrightOnPoints &&= outright;
      if (summary === overall && final.first.has(index)) {
        // For planning across rounds, a specific winner can be necessary even
        // when its opponent is not yet known. Keep the existing known-matchup
        // field for consumers that require immediately determined fixtures.
        if (!row.necessaryRemainingWinners) row.necessaryRemainingWinners = Object.fromEntries(remaining.map((i) => [games[i].id, winners[i]]));
        else for (const i of remaining) {
          if (row.necessaryRemainingWinners[games[i].id] !== winners[i]) delete row.necessaryRemainingWinners[games[i].id];
        }
        if (!row.necessaryWinners) row.necessaryWinners = Object.fromEntries(confirmedRemaining.map((i) => [games[i].id, winners[i]]));
        else for (const i of confirmedRemaining) {
          if (row.necessaryWinners[games[i].id] !== winners[i]) delete row.necessaryWinners[games[i].id];
        }
      }
      row.canFinishFirst ||= final.first.has(index);
      row.canWinOutright ||= final.outright.has(index);
      row.clinchedShare &&= total === null ? rank === 1 && final.alwaysFirst.has(index) : final.alwaysFirst.has(index);
      row.clinchedOutright &&= total === null ? outright : final.alwaysOutright.has(index);
      row.clinchedOutrightWithRecordedScore &&= final.alwaysOutright.has(index);
      row.tiebreakerCanDecideFirst ||= total === null && rank === 1 && leaders.length > 1 &&
        (final.outright.has(index) || !final.alwaysFirst.has(index));
      if (rank === 1 && !row.exampleFirstOnPoints) {
        example ??= Object.fromEntries(games.flatMap(({ id }, i) => initial[i] ? [] : [[id, winners[i]]]));
        row.exampleFirstOnPoints = example;
      }
      // A first-on-points witness can lose the championship tiebreaker.
      // Record a separate actual first-place witness from the same legal traversal.
      if (summary === overall && final.first.has(index) &&
        (!row.exampleFirstFinish || final.outright.has(index) && !row.exampleFirstFinish.soleWinnerPossible)) {
        example ??= Object.fromEntries(games.flatMap(({ id }, i) => initial[i] ? [] : [[id, winners[i]]]));
        row.exampleFirstFinish = { winners: example, soleWinnerPossible: final.outright.has(index),
          tiedOnPoints: leaders.length > 1, requiresFavorableTiebreaker: total === null && !final.alwaysFirst.has(index),
          scoreCanChangeSoleWinner: total === null && final.outright.has(index) && !final.alwaysOutright.has(index) };
      }
      const comparison = summary.headToHead[index];
      const margin = scores[subject] - scores[index];
      comparison.canLead ||= margin > 0;
      comparison.canTie ||= margin === 0;
      comparison.canTrail ||= margin < 0;
      comparison.minMargin = Math.min(comparison.minMargin, margin);
      comparison.maxMargin = Math.max(comparison.maxMargin, margin);
    });
  }

  visitBracketPaths(games, results, entries, (leaf) => {
    const { scores, winners } = leaf;
    order.sort((a, b) => scores[b] - scores[a] || a - b);
    const leaders: number[] = [];
    order.forEach((entry, i) => {
      ranks[entry] = i && scores[entry] === scores[order[i - 1]] ? ranks[order[i - 1]] : i + 1;
      if (ranks[entry] === 1) leaders.push(entry);
    });
    const key = leaders.join(",");
    let final = cache.get(key);
    if (!final) {
      final = firstPlacePossibilities(leaders, entries, total);
      cache.set(key, final);
    }
    record(overall, leaders, final, leaf);
    for (const [gameIndex, byWinner] of byGame) {
      const teamId = winners[gameIndex];
      let branch = byWinner.get(teamId);
      if (!branch) {
        branch = newSummary(entries);
        byWinner.set(teamId, branch);
      }
      record(branch, leaders, final, leaf);
    }
  });

  function finish(summary: ReturnType<typeof newSummary>, evidenceResults: BracketResults | null = results) {
    return {
      paths: summary.paths,
      entries: summary.entries.map((row) => ({
        ...row, eliminated: !row.canFinishFirst,
        eliminationEvidence: row.canFinishFirst ? null : eliminationEvidence(topology, entries, evidenceResults, row),
        onlyTieOnPoints: row.canFinishFirstOnPoints && !row.canWinOutrightOnPoints,
      })),
      headToHead: summary.headToHead.filter((row) => row.entryId !== input.subjectId),
    };
  }
  const baseline = finish(overall);
  const outcomes = (gameId: string, byWinner: Map<string, ReturnType<typeof newSummary>>) => [...byWinner].map(([teamId, summary]) => {
    const evidenceResults = resolveBracketGame(topology, gameId, results).teamIds.every(Boolean) ? { ...results, [gameId]: teamId } : null;
    const outcome = finish(summary, evidenceResults);
    return {
      ...outcome, teamId,
      entries: outcome.entries.map((row, index) => {
        const before = baseline.entries[index];
        return {
          ...row,
          newlyEliminated: !before.eliminated && row.eliminated,
          newlyClinchedOutright: !before.clinchedOutright && row.clinchedOutright,
          newlyClinchedShareOnPoints: !before.clinchedShareOnPoints && row.clinchedShareOnPoints,
          newlyLostOutright: before.canWinOutright && !row.canWinOutright && row.canFinishFirst,
          requiresThisWinner: row.canFinishFirst && byWinner.size > 1 &&
            [...byWinner].every(([id, other]) => id === teamId || !other.entries[index].canFinishFirst),
        };
      }),
    };
  });
  return new Map([...byGame].map(([index, byWinner]) => [games[index].id, { overall: baseline, outcomes: outcomes(games[index].id, byWinner) }]));
}

/** Returns both current results and a separate reconstruction for completed matchups.
 * Historical analyses keep only feeder finals, which necessarily preceded the game.
 * The result store does not retain reliable timing for unrelated or corrected finals. */
export function analyzeCompetitionScenarios(input: ScenarioInput) {
  for (const entry of input.entries) validateBracketPicks(input.topology, entry.picks);
  const current = calculate(input, [input.gameId])?.get(input.gameId);
  if (!current) return null;
  const pointLeaders = current.overall.entries.filter((entry) => entry.clinchedShareOnPoints);
  const awaitingChampionshipScore = current.overall.paths === 1 && input.officialTotal == null &&
    pointLeaders.length > 1 && input.entries.some((entry) => pointLeaders.some((row) => row.entryId === entry.id) &&
      usesChampionshipTiebreaker(entry.rulesSnapshot) && isBracketScore(entry.frozenPrediction) && entry.frozenPrediction <= 999);
  if (!input.results[input.gameId]) return { current: current.overall, comparison: current, historical: false, awaitingChampionshipScore };
  const games = new Map(input.topology.games.map((game) => [game.id, game]));
  const feeders: BracketResults = {};
  function includeFeeders(id: string) {
    for (const source of games.get(id)!.sources) {
      if (source.type !== "winner" || feeders[source.gameId]) continue;
      if (input.results[source.gameId]) feeders[source.gameId] = input.results[source.gameId];
      includeFeeders(source.gameId);
    }
  }
  includeFeeders(input.gameId);
  return { current: current.overall, comparison: calculate({ ...input, results: feeders, officialTotal: null }, [input.gameId])?.get(input.gameId) ?? null, historical: true, awaitingChampionshipScore };
}

export type CompetitionScenarios = NonNullable<ReturnType<typeof analyzeCompetitionScenarios>>;

/** One traversal for all requested upcoming matchups. Historical reconstruction stays game-specific. */
export function analyzeUpcomingCompetitionScenarios(input: Omit<ScenarioInput, "gameId">, gameIds: string[], includeCompletedAnchor = false) {
  for (const entry of input.entries) validateBracketPicks(input.topology, entry.picks);
  const comparisons = calculate(input, includeCompletedAnchor ? gameIds : gameIds.filter((id) => !input.results[id]));
  return new Map<string, CompetitionScenarios>([...(comparisons ?? [])].map(([gameId, comparison]) => [
    gameId, { current: comparison.overall, comparison, historical: false, awaitingChampionshipScore: false },
  ]));
}
