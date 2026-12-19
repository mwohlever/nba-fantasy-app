import type { ScenarioEntry } from "./competitionScenarios";
import { isBracketScore, rankBracketEntries, usesChampionshipTiebreaker } from "./ranking";
import { validateBracketResults } from "./scoring";
import { visitBracketPaths } from "./scenarioTraversal";
import { orderedBracketGames, resolveBracketGame, validateBracketPicks } from "./topology";
import { championshipScoreDistribution, matchupProbability, probabilitySnapshotFresh, type MatchupVenue, type ProbabilitySnapshot } from "./probabilityModel";
import type { BracketGame, BracketResults, BracketTopology } from "./types";

type EntryProbability = { entryId: number; outright: number; shared: number; expectedShare: number; firstOrShared: number };
type Mass = { weight: number; outright: Float64Array; shared: Float64Array; expectedShare: Float64Array };
const accumulator = (length: number): Mass => ({
  weight: 0, outright: new Float64Array(length), shared: new Float64Array(length), expectedShare: new Float64Array(length),
});
type UnavailableReason = "pre_lock" | "snapshot_pending" | "no_entries" | "too_many_games" | "missing_ratings" | "stale_ratings" | "missing_score_model" | "pending_official_score";
export type ProbabilityResult =
  | { status: "unavailable"; reason: UnavailableReason }
  | { status: "available"; paths: number; observedAt: string | null; modelVersion: string | null;
      entries: EntryProbability[]; conditional: { gameId: string; outcomes: { teamId: string; probability: number; entries: EntryProbability[] }[] }[] };

type Input = {
  topology: BracketTopology;
  results: BracketResults;
  entries: ScenarioEntry[];
  poolState: "pre_lock" | "freezing" | "available";
  snapshot: ProbabilitySnapshot | null;
  venue: (game: BracketGame, teams: readonly [string, string]) => MatchupVenue | undefined;
  officialTotal?: number | null;
  conditionalGameIds?: string[];
  maxRemainingGames?: number;
  now?: number;
};

type WinnerMass = { winners: number[]; probability: number };
const prediction = (entry: ScenarioEntry) => usesChampionshipTiebreaker(entry.rulesSnapshot) &&
  isBracketScore(entry.frozenPrediction) && entry.frozenPrediction <= 999 ? entry.frozenPrediction : null;

/** Ranking is constant between adjacent prediction midpoints. Include an integer
 * midpoint as its own interval, with the upper tail extending without a score cap. */
function winningIntervals(leaders: number[], entries: ScenarioEntry[]) {
  const predictions = [...new Set(leaders.map((i) => prediction(entries[i])).filter((p): p is number => p !== null))].sort((a, b) => a - b);
  const boundaries = new Set([1]);
  for (let i = 1; i < predictions.length; i++) {
    const midpoint = (predictions[i - 1] + predictions[i]) / 2;
    boundaries.add(Math.max(1, Math.ceil(midpoint)));
    if (Number.isInteger(midpoint)) boundaries.add(Math.max(1, midpoint + 1));
  }
  const starts = [...boundaries].sort((a, b) => a - b);
  return starts.map((min, i) => ({ min, max: i + 1 < starts.length ? starts[i + 1] - 1 : Infinity,
    winners: rankLeaders(leaders, entries, min) }));
}
function rankLeaders(leaders: number[], entries: ScenarioEntry[], total: number | null) {
  return rankBracketEntries(leaders, total,
    (i) => ({ points: 0, frozenPrediction: entries[i].frozenPrediction, rules: entries[i].rulesSnapshot }),
    (a, b) => a - b).filter((row) => row.rank === 1).map((row) => row.row);
}

function record(mass: Mass, winners: WinnerMass[], weight: number) {
  mass.weight += weight;
  for (const result of winners) {
    const value = weight * result.probability;
    for (const i of result.winners) {
      if (result.winners.length === 1) mass.outright[i] += value;
      else mass.shared[i] += value;
      mass.expectedShare[i] += value / result.winners.length;
    }
  }
}
function finish(mass: Mass, entries: ScenarioEntry[]) {
  return entries.map((entry, i) => {
    const outright = mass.outright[i] / mass.weight, shared = mass.shared[i] / mass.weight;
    return { entryId: entry.id, outright, shared, firstOrShared: outright + shared, expectedShare: mass.expectedShare[i] / mass.weight };
  });
}

/** Authorized callers supply only the fully frozen cohort for one contest.
 * Mathematics remains in competitionScenarios; this calculation never assigns
 * elimination or clinching based on forecast probabilities. */
export function analyzeCompetitionProbability(input: Input): ProbabilityResult {
  const unavailable = (reason: UnavailableReason): ProbabilityResult => ({ status: "unavailable", reason });
  if (input.poolState !== "available") return unavailable(input.poolState === "pre_lock" ? "pre_lock" : "snapshot_pending");
  const { topology, results, entries, snapshot } = input;
  if (!entries.length) return unavailable("no_entries");
  validateBracketResults(topology, results);
  entries.forEach((entry) => validateBracketPicks(topology, entry.picks));
  const games = orderedBracketGames(topology);
  const remaining = games.filter((game) => !results[game.id]).length;
  if (remaining > (input.maxRemainingGames ?? 11)) return unavailable("too_many_games");
  if (remaining && !snapshot) return unavailable("missing_ratings");
  if (remaining && snapshot && !probabilitySnapshotFresh(snapshot, input.now)) return unavailable("stale_ratings");
  const finalIndex = games.findIndex((game) => game.roundKey === "championship");
  const total = !remaining && isBracketScore(input.officialTotal) && input.officialTotal > 0 ? input.officialTotal : null;
  const overall = accumulator(entries.length);
  const conditionals = new Map(games.flatMap((game, index) => !results[game.id] &&
    input.conditionalGameIds?.includes(game.id) && resolveBracketGame(topology, game.id, results).teamIds.every(Boolean)
    ? [[index, new Map<string, Mass>()] as const] : []));
  const forecastCache = new Map<string, WinnerMass[]>();
  const intervalCache = new Map<string, ReturnType<typeof winningIntervals>>();
  const matchupCache = new Map<string, number | null>();
  let paths = 0;
  let failure: UnavailableReason | null = null;
  visitBracketPaths(games, results, entries, ({ winners, matchups, scores, weight }) => {
    paths++;
    if (failure) return;
    if (weight === null) { failure = "missing_ratings"; return; }
    const best = Math.max(...scores);
    const leaders = entries.flatMap((_, i) => scores[i] === best ? [i] : []);
    const leaderKey = leaders.join(",");
    let intervals = intervalCache.get(leaderKey);
    if (!intervals) { intervals = winningIntervals(leaders, entries); intervalCache.set(leaderKey, intervals); }
    let first: WinnerMass[];
    if (total !== null) {
      first = [{ winners: rankLeaders(leaders, entries, total), probability: 1 }];
    } else if (!remaining && intervals.some((interval) => interval.winners.length !== leaders.length)) {
      failure = "pending_official_score";
      return;
    } else if (intervals.length === 1) {
      first = [{ winners: intervals[0].winners, probability: 1 }];
    } else {
      const teams = matchups[finalIndex];
      if (!snapshot || !teams) { failure = "missing_score_model"; return; }
      const key = JSON.stringify([leaders, ...teams]);
      const cached = forecastCache.get(key);
      if (cached) first = cached;
      else {
        const distribution = championshipScoreDistribution(snapshot, teams);
        if (!distribution) { failure = "missing_score_model"; return; }
        first = intervals.map(({ min, max, winners }) => ({ winners, probability: distribution.mass(min, max) }));
        if (first.some((row) => !(row.probability > 0)) || Math.abs(first.reduce((sum, row) => sum + row.probability, 0) - 1) > 1e-8) {
          failure = "missing_score_model";
          return;
        }
        forecastCache.set(key, first);
      }
    }
    record(overall, first, weight);
    for (const [index, byWinner] of conditionals) {
      const winner = winners[index];
      const mass = byWinner.get(winner) ?? accumulator(entries.length);
      record(mass, first, weight);
      byWinner.set(winner, mass);
    }
  }, (game, teams) => {
    if (!snapshot) return null;
    const key = JSON.stringify([game.id, ...teams]);
    if (!matchupCache.has(key)) matchupCache.set(key, matchupProbability(snapshot, teams, input.venue(game, teams)));
    return matchupCache.get(key) ?? null;
  });
  if (failure) return unavailable(failure);
  if (!paths || Math.abs(overall.weight - 1) > 1e-8) throw new Error("Incomplete tournament probability mass.");
  return { status: "available", paths, observedAt: remaining ? snapshot!.observedAt : null,
    modelVersion: remaining ? snapshot!.modelVersion : null, entries: finish(overall, entries),
    conditional: [...conditionals].map(([index, byWinner]) => ({ gameId: games[index].id,
      outcomes: [...byWinner].map(([teamId, mass]) => ({ teamId, probability: mass.weight / overall.weight, entries: finish(mass, entries) })) })) };
}
