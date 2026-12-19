import type { ScenarioEntry } from "./competitionScenarios";
import { isBracketScore, rankBracketEntries, usesChampionshipTiebreaker } from "./ranking";
import { validateBracketResults } from "./scoring";
import { visitBracketPaths } from "./scenarioTraversal";
import { orderedBracketGames, resolveBracketGame, validateBracketPicks } from "./topology";
import { championshipScoreDistribution, matchupProbability, probabilitySnapshotFresh, type MatchupVenue, type ProbabilitySnapshot } from "./probabilityModel";
import type { BracketGame, BracketResults, BracketTopology } from "./types";

export type EntryProbability = { entryId: number; outright: number; shared: number; expectedShare: number; firstOrShared: number;
  top2: number | null; top3: number | null };
type Mass = { weight: number; outright: Float64Array; shared: Float64Array; expectedShare: Float64Array;
  top2: Float64Array; top3: Float64Array; uncertainTop2: Set<number>; uncertainTop3: Set<number> };
const accumulator = (length: number): Mass => ({
  weight: 0, outright: new Float64Array(length), shared: new Float64Array(length), expectedShare: new Float64Array(length),
  top2: new Float64Array(length), top3: new Float64Array(length), uncertainTop2: new Set(), uncertainTop3: new Set(),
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

type RankedPositions = { first: number[]; top2: number[]; top3: number[] };
type RankedMass = RankedPositions & { probability: number };
type GroupMass = { outcomes: RankedMass[]; uncertainTop2?: number[]; uncertainTop3?: number[] };
const prediction = (entry: ScenarioEntry) => usesChampionshipTiebreaker(entry.rulesSnapshot) &&
  isBracketScore(entry.frozenPrediction) && entry.frozenPrediction <= 999 ? entry.frozenPrediction : null;

/** Higher scoring entries always rank ahead. Evaluate only score groups that
 * can touch the top three, preserving the count of all entries ahead (shared
 * ranks skip subsequent positions). */
function rankPositions(group: number[], ahead: number, entries: ScenarioEntry[], total: number | null): RankedPositions {
  const ranked = rankBracketEntries(group, total,
    (i) => ({ points: 0, frozenPrediction: entries[i].frozenPrediction, rules: entries[i].rulesSnapshot }),
    (a, b) => a - b);
  const within = (position: number) => ranked.filter((row) => ahead + row.rank <= position).map((row) => row.row).sort((a,b) => a-b);
  return { first: within(1), top2: within(2), top3: within(3) };
}

/** Second and third place can change at midpoints between nonadjacent
 * predictions as well. Every pairwise boundary is represented, including
 * integer ties and the open-ended upper tail. */
function placementIntervals(group: number[], ahead: number, entries: ScenarioEntry[]) {
  const predictions = [...new Set(group.map((i) => prediction(entries[i])).filter((p): p is number => p !== null))].sort((a,b) => a-b);
  const boundaries = new Set([1]);
  for (let i = 0; i < predictions.length; i++) {
    for (let j = i + 1; j < predictions.length; j++) {
      const midpoint = (predictions[i] + predictions[j]) / 2;
      boundaries.add(Math.max(1, Math.ceil(midpoint)));
      if (Number.isInteger(midpoint)) boundaries.add(Math.max(1, midpoint + 1));
    }
  }
  const starts = [...boundaries].sort((a,b) => a-b);
  return starts.map((min,i) => ({ min, max: i + 1 < starts.length ? starts[i+1] - 1 : Infinity,
    ...rankPositions(group, ahead, entries, min) }));
}

function changedMembership(intervals: RankedPositions[], key: keyof RankedPositions, group: number[]) {
  return group.filter((index) => intervals.some((interval) => interval[key].includes(index) !== intervals[0][key].includes(index)));
}

function record(mass: Mass, groups: GroupMass[], weight: number) {
  mass.weight += weight;
  for (const group of groups) {
    group.uncertainTop2?.forEach((index) => mass.uncertainTop2.add(index));
    group.uncertainTop3?.forEach((index) => mass.uncertainTop3.add(index));
    for (const result of group.outcomes) {
      const value = weight * result.probability;
      for (const i of result.first) {
        if (result.first.length === 1) mass.outright[i] += value;
        else mass.shared[i] += value;
        mass.expectedShare[i] += value / result.first.length;
      }
      for (const i of result.top2) mass.top2[i] += value;
      for (const i of result.top3) mass.top3[i] += value;
    }
  }
}
function finish(mass: Mass, entries: ScenarioEntry[]): EntryProbability[] {
  return entries.map((entry, i) => {
    const outright = mass.outright[i] / mass.weight, shared = mass.shared[i] / mass.weight;
    const firstOrShared = Math.min(1, outright + shared);
    const top2 = mass.uncertainTop2.has(i) ? null : Math.min(1, Math.max(firstOrShared, mass.top2[i] / mass.weight));
    const top3 = mass.uncertainTop3.has(i) ? null : Math.min(1, Math.max(top2 ?? firstOrShared, mass.top3[i] / mass.weight));
    return { entryId: entry.id, outright, shared, firstOrShared, expectedShare: mass.expectedShare[i] / mass.weight, top2, top3 };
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
  const forecastCache = new Map<string, GroupMass>();
  const intervalCache = new Map<string, ReturnType<typeof placementIntervals>>();
  const matchupCache = new Map<string, number | null>();
  let paths = 0;
  let failure: UnavailableReason | null = null;
  visitBracketPaths(games, results, entries, ({ winners, matchups, scores, weight }) => {
    paths++;
    if (failure) return;
    if (weight === null) { failure = "missing_ratings"; return; }
    const order = entries.map((_,i) => i).sort((a,b) => scores[b] - scores[a] || a-b);
    const groups: GroupMass[] = [];
    for (let ahead = 0; ahead < Math.min(3, order.length);) {
      let end = ahead + 1;
      while (end < order.length && scores[order[end]] === scores[order[ahead]]) end++;
      const group = order.slice(ahead,end).sort((a,b) => a-b);
      const offset = ahead;
      ahead = end;
      if (total !== null || group.length === 1) {
        groups.push({ outcomes: [{ ...rankPositions(group, offset, entries, total), probability: 1 }] });
        continue;
      }
      const groupKey = `${offset}:${group.join(",")}`;
      let intervals = intervalCache.get(groupKey);
      if (!intervals) { intervals = placementIntervals(group, offset, entries); intervalCache.set(groupKey, intervals); }
      const teams = matchups[finalIndex];
      const key = JSON.stringify([groupKey, teams]);
      const cached = forecastCache.get(key);
      if (cached) { groups.push(cached); continue; }
      if (!remaining && offset === 0 && intervals.some((interval) => interval.first.length !== group.length)) {
        failure = "pending_official_score"; return;
      }
      const uncertainFirst = changedMembership(intervals, "first", group);
      const possible = remaining ? intervals : [...intervals, { ...intervals[0], ...rankPositions(group, offset, entries, null) }];
      const uncertainTop2 = changedMembership(possible, "top2", group);
      const uncertainTop3 = changedMembership(possible, "top3", group);
      let calculated: GroupMass;
      if (!uncertainFirst.length && !uncertainTop2.length && !uncertainTop3.length) {
        calculated = { outcomes: [{ ...intervals[0], probability: 1 }] };
      } else {
        const distribution = remaining && snapshot && teams ? championshipScoreDistribution(snapshot, teams) : null;
        if (!distribution) {
          if (uncertainFirst.length) { failure = remaining ? "missing_score_model" : "pending_official_score"; return; }
          // Preserve a settled first-place estimate if only lower placements
          // depend on unavailable championship score evidence.
          calculated = { outcomes: [{ ...intervals[0], probability: 1 }], uncertainTop2, uncertainTop3 };
        } else {
          const outcomes = intervals.map((interval) => ({ ...interval, probability: distribution.mass(interval.min, interval.max) }));
          if (outcomes.some((row) => !(row.probability > 0)) || Math.abs(outcomes.reduce((sum,row) => sum + row.probability,0)-1) > 1e-8) {
            failure = "missing_score_model"; return;
          }
          calculated = { outcomes };
        }
      }
      forecastCache.set(key, calculated);
      groups.push(calculated);
    }
    record(overall, groups, weight);
    for (const [index, byWinner] of conditionals) {
      const winner = winners[index];
      const mass = byWinner.get(winner) ?? accumulator(entries.length);
      record(mass, groups, weight);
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
