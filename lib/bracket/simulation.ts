import { analyzeCompetitionScenarios, analyzeUpcomingCompetitionScenarios, type ScenarioEntry } from "./competitionScenarios";
import { closestChampionshipTotal } from "./ranking";
import { buildInsightsOverview, type InsightsPerspective, type InsightsResponse } from "./insightsOverview";
import { rankGamesToWatch } from "./gamesToWatch";
import { downstreamGameIds } from "./dependencies";
import { deriveGameImplications } from "./gameImplications";
import { resolveBracketGame, validateBracketPicks } from "./topology";
import { scoreBracket, validateBracketResults } from "./scoring";
import type { BracketPicks, BracketResults, BracketSource, BracketTopology } from "./types";
import type { ImplicationSelection, ImplicationSubject, ImplicationsResponse } from "./gameImplications.server";
import type { BracketGameCenterMatchup } from "./gameCenter";
import type { LiveScoreGame } from "@/components/live-scores/LiveScoreCard";
import { bracketContestLockContext } from "./lifecycle";
import { bracketInsightVisibility } from "./insights";
import { analyzeCompetitionProbability } from "./competitionProbability";
import { cfpMatchupVenue, probabilityMaxAgeMs, probabilityModelVersion, type ProbabilitySnapshot } from "./probabilityModel";
import { contestProbabilityPresentation } from "./probabilityPresentation";
import { firstPlaceHistoryMetrics } from "./probabilityHistory";

// Fictional IDs, teams and entrants. This module has no database, provider or network dependencies.
const team = (seed: number): BracketSource => ({ type: "team", teamId: `sim-team-${seed}` });
const winner = (gameId: string): BracketSource => ({ type: "winner", gameId });
const game = (id: string, roundKey: string, roundOrder: number, gameOrder: number, a: BracketSource, b: BracketSource) => ({ id, roundKey, roundOrder, gameOrder, sources: [a, b] as [BracketSource, BracketSource] });
export const simulationTopology: BracketTopology = { games: [
  game("r1-1", "first_round", 1, 1, team(8), team(9)), game("r1-2", "first_round", 1, 2, team(5), team(12)),
  game("r1-3", "first_round", 1, 3, team(7), team(10)), game("r1-4", "first_round", 1, 4, team(6), team(11)),
  game("qf-1", "quarterfinal", 2, 1, team(1), winner("r1-1")), game("qf-2", "quarterfinal", 2, 2, team(4), winner("r1-2")),
  game("qf-3", "quarterfinal", 2, 3, team(2), winner("r1-3")), game("qf-4", "quarterfinal", 2, 4, team(3), winner("r1-4")),
  game("sf-1", "semifinal", 3, 1, winner("qf-1"), winner("qf-2")), game("sf-2", "semifinal", 3, 2, winner("qf-3"), winner("qf-4")),
  game("champ", "championship", 4, 1, winner("sf-1"), winner("sf-2")),
] };
const teamLabels = ["Summit Eagles", "Harbor Bears", "Canyon Wolves", "Prairie Hawks", "Forest Owls", "Valley Foxes", "Mesa Rams", "River Rebels", "Lake Lions", "Coastal Sharks", "Desert Knights", "Mountain Bulls"];
export const simulationTeams = teamLabels.map((displayName, index) => ({ seed: index + 1, providerTeamId: `sim-team-${index + 1}`, displayName,
  abbreviation: displayName.split(" ")[0], logoUrl: `/simulation/cfp-team.svg` }));
const selections = [
  [8, 5, 7, 6, 8, 5, 2, 3, 5, 2, 5], // Alex wins with River today, then loses to Forest in the semi.
  [8, 5, 7, 6, 8, 5, 2, 3, 8, 2, 8], // Jordan's champion depends on three future River wins.
  [9, 12, 10, 11, 9, 12, 10, 11, 9, 10, 9], // Casey's major upset bracket.
  [8, 5, 7, 6, 1, 4, 2, 3, 1, 2, 2], // Taylor wins today but loses River in the next round.
];
export const simulationEntries: Array<ScenarioEntry & { label: string; entrantName: string; entrantId?: string; bracketNumber?: number }> = ["Alex", "Jordan", "Casey", "Taylor"].map((name, index) => ({ id: index + 1, entrantName: name, label: `${name} (fictional) · Bracket 1`,
  picks: Object.fromEntries(simulationTopology.games.map((node, i) => [node.id, `sim-team-${selections[index][i]}`])) as BracketPicks,
  // Casey’s alternate points exercise per-entry frozen scoring in the fictional fixture.
  rules: index === 2 ? { first_round: 7, quarterfinal: 19, semifinal: 33, championship: 61 }
    : { first_round: 10, quarterfinal: 20, semifinal: 40, championship: 80 } }));

export type SimulationPhase = "pregame" | "live" | "provider_final" | "official_final";
type SimulationHistoryFrame = { results: BracketResults; championshipTotal?: number };
export type SimulationState = { results: BracketResults; phases: Record<string, SimulationPhase>; winners: Record<string, string>; revision: number; preset?: string; championshipTotal?: number; historyFrames?: SimulationHistoryFrame[] };
export const initialSimulationState = (): SimulationState => ({ results: {}, phases: {}, winners: {}, revision: 0 });

/** A correction/removal invalidates descendants before rebuilding the official result map. */
export function transitionSimulation(state: SimulationState, gameId: string, phase: SimulationPhase, winnerId?: string): SimulationState {
  validateBracketResults(simulationTopology, state.results);
  const participants = resolveBracketGame(simulationTopology, gameId, state.results).teamIds;
  if (phase !== "pregame" && participants.some((id) => id === null)) throw new Error("Finalize the feeder games first to establish this matchup.");
  const chosen = winnerId ?? state.winners[gameId] ?? participants[0];
  if ((phase === "provider_final" || phase === "official_final") && (!chosen || !participants.includes(chosen))) throw new Error("Choose a legal participant as the simulated winner.");
  const next = { ...state, results: { ...state.results }, phases: { ...state.phases }, winners: { ...state.winners }, revision: state.revision + 1 };
  const oldResult = state.results[gameId] ?? null;
  const newResult = phase === "official_final" ? chosen : null;
  if (oldResult !== newResult) for (const id of downstreamGameIds(simulationTopology, gameId)) {
    delete next.results[id]; delete next.phases[id]; delete next.winners[id];
  }
  delete next.results[gameId];
  next.phases[gameId] = phase;
  if (chosen && participants.includes(chosen)) next.winners[gameId] = chosen; else delete next.winners[gameId];
  if (!next.results.champ || gameId === "champ" && oldResult !== newResult) delete next.championshipTotal;
  if (newResult) next.results[gameId] = newResult;
  validateBracketResults(simulationTopology, next.results);
  if (oldResult !== newResult) next.historyFrames = [...(state.historyFrames ?? [{ results: state.results, championshipTotal: state.championshipTotal }]),
    { results: next.results, championshipTotal: next.championshipTotal }];
  return next;
}

export function correctSimulationChampionshipTotal(state: SimulationState, total: number): SimulationState {
  if (!state.results.champ || !Number.isSafeInteger(total) || total < 1) throw new Error("Finalize the championship before correcting its score.");
  return { ...state, championshipTotal: total, revision: state.revision + 1,
    historyFrames: total === state.championshipTotal ? state.historyFrames : [...(state.historyFrames ?? [{ results: state.results, championshipTotal: state.championshipTotal }]), { results: state.results, championshipTotal: total }] };
}

/** Convenience for later-round testing: establishes legal feeders using an explicitly chosen fictional bracket. */
export function prepareSimulationMatchup(state: SimulationState, gameId: string, entryId: number): SimulationState {
  const entry = simulationEntriesFor(state).find((row) => row.id === entryId);
  if (!entry) throw new Error("Unknown fictional entrant.");
  let next = state;
  const visit = (id: string) => {
    const node = simulationTopology.games.find((node) => node.id === id);
    if (!node) throw new Error("Unknown simulation game.");
    for (const source of node.sources) if (source.type === "winner") {
      visit(source.gameId);
      const participants = resolveBracketGame(simulationTopology, source.gameId, next.results).teamIds;
      const pick = entry.picks[source.gameId];
      const selected = pick && participants.includes(pick) ? pick : participants.find((id) => id !== null)!;
      next = transitionSimulation(next, source.gameId, "official_final", selected);
    }
  };
  visit(gameId);
  return next;
}

export function simulationMatchup(state: SimulationState, gameId: string): { matchup: BracketGameCenterMatchup; provider: LiveScoreGame | null } {
  const node = resolveBracketGame(simulationTopology, gameId, state.results);
  const phase = state.phases[gameId] ?? "pregame";
  const participant = (id: string | null, index: number) => id ? { status: "resolved" as const, team: simulationTeams.find((team) => team.providerTeamId === id)! }
    : { status: "unresolved" as const, sourceLabel: node.sources[index].type === "winner" ? `Winner of ${node.sources[index].gameId}` : "TBD" };
  const matchup: BracketGameCenterMatchup = { gameKey: gameId, gameOrder: node.gameOrder, scheduledAt: null,
    officialStatus: phase === "official_final" ? "final" : phase === "live" ? "in_progress" : "scheduled",
    participants: { a: participant(node.teamIds[0], 0), b: participant(node.teamIds[1], 1) }, provider: { mappingState: "unmapped" } };
  if (phase === "pregame" || node.teamIds.some((id) => !id)) return { matchup, provider: null };
  const selected = state.winners[gameId] ?? node.teamIds[0];
  const live = phase === "live";
  const correctedTotal = gameId === "champ" && phase === "official_final" ? state.championshipTotal : undefined;
  const winnerScore = correctedTotal === undefined ? 27 : Math.floor(correctedTotal / 2) + 1;
  const loserScore = correctedTotal === undefined ? 17 : correctedTotal - winnerScore;
  const toTeam = (id: string) => {
    const team = simulationTeams.find((team) => team.providerTeamId === id)!;
    return { id, displayName: team.displayName, abbreviation: team.abbreviation, logo: team.logoUrl, rank: team.seed,
      record: null, conferenceId: null, score: id === selected ? live ? 14 : winnerScore : live ? 7 : loserScore, winner: !live && id === selected };
  };
  return { matchup, provider: { espnEventId: `simulation-${gameId}`, name: "Simulated CFP game", shortName: null, kickoffAt: "",
    awayTeam: toTeam(node.teamIds[0]!), homeTeam: toTeam(node.teamIds[1]!), status: live ? "in" : "post", statusDetail: live ? "Q3 · 8:42 (simulated)" : "Final (simulated)",
    completed: !live, winnerTeamId: live ? null : selected, odds: null } };
}

export function simulationResponse(state: SimulationState, gameId: string | undefined, selection?: ImplicationSelection, preLock = false, includeExact = true, ratingsState: SimulationRatingsState = "available"): ImplicationsResponse {
  const entries = simulationEntriesFor(state);
  const subjects: ImplicationSubject[] = entries.map((entry) => ({ contestId: "cfp-simulation", competitionId: 0,
    entryId: entry.id, masterBracketId: `sim-master-${entry.id}`, entrantId: entry.entrantId ?? `sim-entrant-${entry.id}`, entrantName: entry.entrantName,
    isAccountOwner: (entry.entrantId ?? `sim-entrant-${entry.id}`) === "sim-entrant-1", isManagedByViewer: entry.id === 3, bracketNumber: entry.bracketNumber ?? 1, label: entry.label, snapshotStatus: "frozen" }));
  const subject = subjects.find((row) => row.entryId === selection?.entryId) ?? null;
  const node = gameId ? simulationTopology.games.find((row) => row.id === gameId) : undefined;
  if (gameId && !node) throw new Error("Unknown simulation game.");
  const entry = subject ? entries.find((entry) => entry.id === subject.entryId)! : null;
  // Fictional contest control: game phases never independently change privacy.
  const lock = { contestStatus: preLock ? "open" : "locked", contestLockAt: null };
  const evaluatedAt = new Date();
  const contestLock = bracketContestLockContext(lock, evaluatedAt);
  const visibility = bracketInsightVisibility(lock, entries.map((entry) => ({ id: entry.id, entrantId: `sim-entrant-${entry.id}`,
    lockedAt: "2000-01-01T00:00:00.000Z", picks: entry.picks, rulesSnapshot: { scoring: { roundPoints: entry.rules } } })), evaluatedAt);
  const championshipProvider = state.results.champ ? simulationMatchup(state, "champ").provider : null;
  const officialProvider = node?.roundKey === "championship" ? championshipProvider : null;
  const officialTotal = championshipProvider ? championshipProvider.homeTeam.score! + championshipProvider.awayTeam.score! : null;
  const competitionScenarios = includeExact && node && entry && visibility.pool === "available" && state.preset && (state.preset in exactPresets || state.preset.startsWith("probability-"))
    ? analyzeCompetitionScenarios({ topology: simulationTopology, results: state.results, entries, subjectId: entry.id, gameId: node.id, officialTotal })
    : null;
  const teamNames = Object.fromEntries(simulationTeams.map((team) => [team.providerTeamId, team.displayName]));
  const probability = includeExact && node && entry && visibility.pool === "available" ? contestProbabilityPresentation(simulationForecast(state, [node.id], false, ratingsState), subjects, String(state.revision), teamNames) : undefined;
  if (probability) probability.history = simulationProbabilityHistory(state);
  return { groupId: "simulation-only", contestId: "cfp-simulation", competitionId: 0, subjects, subject, probability,
    contestLock, poolState: visibility.pool, readiness: subject ? "available" : "selection_required",
    game: node ? { gameId: node.id, bracketGameId: simulationTopology.games.indexOf(node) + 1, providerEventId: null,
      officialStatus: state.results[node.id] ? "final" : state.phases[node.id] === "live" ? "in_progress" : "scheduled", officialWinner: state.results[node.id] ?? null,
      ...(officialProvider ? { officialChampionshipScore: { homeTeamId: officialProvider.homeTeam.id, awayTeamId: officialProvider.awayTeam.id,
        homeScore: officialProvider.homeTeam.score!, awayScore: officialProvider.awayTeam.score! } } : {}) } : null,
    competitionScenarios,
    analysis: node && entry ? deriveGameImplications({ topology: simulationTopology, gameId: node.id, results: state.results, subject: entry, officialTotal,
      rivals: visibility.pool === "available" ? entries : null }) : null,
    teamNames,
    freshness: { readAt: new Date().toISOString(), topologyVersion: 1, resultsVersion: String(state.revision) } };
}

export function simulationWatch(state: SimulationState, entryId: number, preLock: boolean, ratingsState: SimulationRatingsState = "available") {
  const selection = { entryId };
  const context = simulationResponse(state, undefined, selection, preLock);
  const upcoming = simulationTopology.games.filter((node) => !state.results[node.id]);
  const games = upcoming.filter((node) => node.roundOrder === Math.min(...upcoming.map((game) => game.roundOrder))).map((node) => ({ node, ...simulationMatchup(state, node.id) }));
  const resolved = games.filter(({ matchup }) => matchup.participants.a.team && matchup.participants.b.team);
  const exact = !preLock ? analyzeUpcomingCompetitionScenarios({
    topology: simulationTopology, results: state.results, entries: simulationEntriesFor(state), subjectId: entryId,
  }, resolved.map(({ node }) => node.id)) : null;
  const probability = !preLock ? contestProbabilityPresentation(simulationForecast(state, resolved.map(({ node }) => node.id), false, ratingsState), context.subjects, String(state.revision), context.teamNames) : undefined;
  return { ...context, games: rankGamesToWatch(games.map(({ node, matchup, provider }) => ({
    response: { ...simulationResponse(state, node.id, selection, preLock, false), competitionScenarios: exact?.get(node.id), probability },
    roundOrder: node.roundOrder, matchup, provider,
  }))) };
}

export function simulationInsights(state: SimulationState, entryId: number, preLock: boolean, perspective: InsightsPerspective, ratingsState: SimulationRatingsState = "available"): InsightsResponse {
  const entries = simulationEntriesFor(state);
  const context = simulationResponse(state, undefined, { entryId }, preLock, false);
  const subjects = context.subjects.map((subject) => ({
    ...subject, isManagedByViewer: subject.entrantId === "sim-entrant-3",
    snapshotStatus: preLock ? "draft" as const : subject.snapshotStatus,
  })).filter((subject) => !preLock || subject.isAccountOwner || subject.isManagedByViewer);
  const subject = perspective === "participant" ? subjects.find((row) => row.entryId === entryId) ?? subjects[0] ?? null : null;
  const championship = state.results.champ ? simulationMatchup(state, "champ").provider : null;
  const officialTotal = championship ? championship.homeTeam.score! + championship.awayTeam.score! : null;
  const probability = preLock ? undefined : contestProbabilityPresentation(simulationForecast(state, simulationTopology.games.map((game) => game.id), false, ratingsState), subjects, String(state.revision), context.teamNames);
  const overview = buildInsightsOverview({
    context: { ...context, subject, subjects, probability }, perspective, topology: simulationTopology, results: state.results,
    officialTotal, selected: entries.find((entry) => entry.id === subject?.entryId) ?? null,
    frozen: preLock ? null : entries,
    games: simulationTopology.games.map(({ id }) => ({
      gameId: id, scheduledAt: simulationMatchup(state, id).matchup.scheduledAt,
      status: state.results[id] ? "final" : state.phases[id] === "live" ? "in_progress" :
        state.phases[id] === "provider_final" ? "updating" : "scheduled",
    })),
  });
  if (probability) probability.history = simulationProbabilityHistory(state);
  return { ...context, ...overview, probability, subject, subjects: perspective === "participant" ? subjects : [],
    readiness: subject ? "available" : "selection_required" };
}

export function simulationStandings(state: SimulationState) {
  return simulationEntriesFor(state).map((entry) => ({ id: entry.id, label: entry.label, prediction: entry.frozenPrediction, ...scoreBracket(simulationTopology, entry.picks, state.results, entry.rules) }));
}

export type SimulationRatingsState = "available" | "missing" | "stale";

export function simulationForecast(state: SimulationState, conditionalGameIds: string[], preLock: boolean, ratingsState: SimulationRatingsState) {
  const now = Date.parse("2026-12-19T00:00:00Z");
  // Explicitly fictional strengths and season scoring histories; no provider access.
  const snapshot: ProbabilitySnapshot = { sport: "college_football", season: 2026, modelVersion: probabilityModelVersion,
    observedAt: new Date(now - (ratingsState === "stale" ? probabilityMaxAgeMs + 1 : 0)).toISOString(),
    teams: Object.fromEntries(simulationTeams.map((team) => [team.providerTeamId, {
      elo: 1900 - 45 * team.seed, games: 12, scored: 12 * (39 - team.seed), allowed: 12 * (18 + team.seed),
    }])) };
  const entries = simulationEntriesFor(state);
  const championship = state.results.champ ? simulationMatchup(state, "champ").provider : null;
  const officialTotal = championship ? championship.homeTeam.score! + championship.awayTeam.score! : null;
  const input = { topology: simulationTopology, entries, results: state.results, officialTotal };
  const seeds = Object.fromEntries(simulationTeams.map((team) => [team.providerTeamId, team.seed]));
  return analyzeCompetitionProbability({ ...input, poolState: preLock ? "pre_lock" : "available",
    snapshot: ratingsState === "missing" ? null : snapshot, venue: (game, teams) => cfpMatchupVenue(game, teams, seeds), conditionalGameIds, now });
}

export function simulationProbabilityHistory(state: SimulationState): import("./probabilityHistory").ProbabilityHistoryPoint[] {
  const frames = state.historyFrames ?? [{ results: state.results, championshipTotal: state.championshipTotal }];
  return frames.flatMap((frame, index) => {
    const historical = { ...state, ...frame, championshipTotal: frame.championshipTotal, phases: Object.fromEntries(Object.keys(frame.results).map((id) => [id, "official_final" as const])),
      winners: frame.results as Record<string,string> };
    const forecast = simulationForecast(historical, [], false, "available");
    if (forecast.status !== "available") return [];
    const time = new Date(Date.parse("2026-12-19T00:00:00Z") + index * 60 * 60 * 1000).toISOString();
    return [{ eventId: index + 1, observedAt: time, recordedAt: time, provenance: index ? "archived_ratings" as const : "baseline" as const,
      modelVersion: probabilityModelVersion, ratingObservedAt: "2026-12-19T00:00:00.000Z",
      resultState: Object.fromEntries(Object.entries(frame.results).flatMap(([id, winner]) => winner ? [[id, { winner, score: id === "champ" ? { total: frame.championshipTotal ?? 44 } : null, round: simulationTopology.games.find((game) => game.id === id)?.roundKey, roundSize: simulationTopology.games.filter((game) => game.roundKey === simulationTopology.games.find((node) => node.id === id)?.roundKey).length }]] : [])),
      entries: firstPlaceHistoryMetrics(forecast.entries) }];
  });
}

export function simulationProbability(state: SimulationState, gameId: string, preLock: boolean, ratingsState: SimulationRatingsState = "available") {
  const entries = simulationEntriesFor(state);
  const championship = state.results.champ ? simulationMatchup(state, "champ").provider : null;
  const officialTotal = championship ? championship.homeTeam.score! + championship.awayTeam.score! : null;
  const input = { topology: simulationTopology, entries, results: state.results, officialTotal };
  const forecast = simulationForecast(state, [gameId], preLock, ratingsState);
  const mathematical = preLock ? null : analyzeUpcomingCompetitionScenarios({ ...input, subjectId: entries[0].id }, [gameId], true).get(gameId)?.current;
  return { forecast, mathematical, entrants: preLock ? [] : entries.map(({ id, entrantName, bracketNumber, frozenPrediction }) => ({ id, entrantName, bracketNumber, frozenPrediction })) };
}

const exactPresets: Record<string, { label: string; gameId: string; feeder: number; entryId: number; winner?: string }> = {
  "exact-rival": { label: "Exact · A rival can be eliminated", gameId: "sf-1", feeder: 1, entryId: 3 },
  "exact-self": { label: "Exact · The viewed bracket needs a win", gameId: "champ", feeder: 1, entryId: 4 },
  "exact-champion-alive": { label: "Exact · Champion gone, first still possible", gameId: "sf-2", feeder: 1, entryId: 4, winner: "sim-team-3" },
  "exact-champion-out": { label: "Exact · Champion gone and eliminated", gameId: "sf-1", feeder: 1, entryId: 1, winner: "sim-team-8" },
  "exact-clinch": { label: "Exact · A win can clinch first", gameId: "champ", feeder: 1, entryId: 1 },
  "exact-clinched": { label: "Exact · Already clinched", gameId: "champ", feeder: 3, entryId: 3 },
  "exact-tiebreak": { label: "Exact · Identical picks, different predictions", gameId: "champ", feeder: 4, entryId: 1 },
  "exact-correction": { label: "Exact · Final score and winner corrections", gameId: "champ", feeder: 4, entryId: 1, winner: "sim-team-2" },
  "exact-multiple": { label: "Exact · One participant, two brackets", gameId: "sf-1", feeder: 1, entryId: 1 },
};

export const simulationPresets = [
  { id: "probability-placement-top3", label: "Finishing positions · Eliminated from 1st, Top 3 alive" },
  { id: "probability-placement-top2", label: "Finishing positions · Eliminated from 1st, Top 2 alive" },
  { id: "probability-placement-out", label: "Finishing positions · Top 3 out of reach" },
  { id: "probability-history", label: "Chance to Win · Tournament history (11 participants)" },
  { id: "probability-eleven", label: "Chance to Win · Eleven participants" },
  { id: "probability-start", label: "Chance to Win · Before first game" },
  { id: "probability-shared", label: "Chance to Win · Identical picks and shared first" },
  { id: "default", label: "Original conflicting paths" }, { id: "standard", label: "Conflicting picks · standard CFP scoring" }, { id: "unanimous", label: "Everyone agrees; later picks split" },
  { id: "watch-upset", label: "Watch · A unique upset pick" }, { id: "quiet", label: "Low-impact early game" }, { id: "unique", label: "Unique championship pick threatened" },
  { id: "strategy-quarterfinal", label: "Strategy · Quarterfinals (first round complete)" }, { id: "opposed", label: "Opposing semifinal picks" }, { id: "shared", label: "Earn today; preserve a rival’s bigger path" },
  { id: "eliminated", label: "Viewed pick already eliminated" }, { id: "upset", label: "Major upset and lost future picks" },
  { id: "championship", label: "Championship: split contest" }, { id: "complete", label: "Completed tournament and final positions" },
  { id: "story-finalists", label: "Insights · Shared champion, unique finalist" },
  { id: "story-lookalikes", label: "Insights · Similar brackets, different champions" },
  { id: "story-contrast", label: "Insights · Contrasting first-round picks" },
  { id: "story-indirect", label: "Insights · A rival’s result matters after your pick is out" },
  ...Object.entries(exactPresets).map(([id, preset]) => ({ id, label: preset.label })),
];

export function simulationEntriesFor(state: SimulationState) {
  const entries = simulationEntries.map((entry) => ({ ...entry, picks: { ...entry.picks }, rules: { ...entry.rules } }));
  if (state.preset === "standard" || state.preset === "watch-upset" || state.preset && state.preset in exactPresets) for (const entry of entries) entry.rules = { ...simulationEntries[0].rules };
  if (state.preset?.startsWith("story-")) for (const [index, entry] of entries.entries()) {
    entry.rules = { ...simulationEntries[0].rules };
    if (state.preset === "story-finalists") {
      if (index === 2) Object.assign(entry.picks, { "qf-3": "sim-team-2", "sf-2": "sim-team-2" });
      else entry.picks = { ...simulationEntries[3].picks };
      entry.picks.champ = "sim-team-2";
    } else if (state.preset === "story-lookalikes" && index === 1) {
      entry.picks = { ...simulationEntries[0].picks, champ: "sim-team-2" };
    }
  }
  if (state.preset === "quiet") for (const entry of entries) { entry.picks = { ...simulationEntries[3].picks }; entry.rules = { ...simulationEntries[0].rules }; }
  if (state.preset === "unanimous") for (const [index, entry] of entries.entries()) {
    entry.picks = { ...simulationEntries[0].picks, "qf-1": "sim-team-8", "qf-2": index < 2 ? "sim-team-5" : "sim-team-4",
      "sf-1": index < 2 ? "sim-team-5" : "sim-team-4", champ: "sim-team-2" };
    entry.rules = { ...simulationEntries[0].rules };
  }
  if (state.preset === "championship" || state.preset === "complete") for (const [index, entry] of entries.entries()) {
    entry.picks = { ...simulationEntries[3].picks, champ: index < 2 ? "sim-team-1" : "sim-team-2" };
    entry.rules = { ...simulationEntries[0].rules };
  }
  if (state.preset === "exact-tiebreak" || state.preset === "exact-correction") {
    for (const [index, entry] of entries.entries()) {
      entry.picks = { ...simulationEntries[3].picks };
      entry.rulesSnapshot = { tiebreaker: closestChampionshipTotal };
      entry.frozenPrediction = [44, 56, 68, null][index];
    }
  }
  if (state.preset?.startsWith("probability-")) {
    for (const [index, entry] of entries.entries()) {
      entry.rules = { ...simulationEntries[0].rules };
      entry.rulesSnapshot = { tiebreaker: closestChampionshipTotal };
      entry.frozenPrediction = (state.preset === "probability-shared" ? [50, 50, 68, null] : [44, 56, 68, null])[index];
      if (state.preset === "probability-shared") entry.picks = { ...simulationEntries[3].picks };
    }
  }
  if (state.preset === "probability-eleven" || state.preset === "probability-history" || state.preset?.startsWith("probability-placement-")) {
    for (const [index, name] of ["Morgan", "Riley", "Quinn", "Avery", "Sam", "Jamie", "Drew"].entries()) {
      const picks: BracketPicks = {};
      for (const [gameIndex, node] of simulationTopology.games.entries()) {
        const teams = resolveBracketGame(simulationTopology, node.id, picks).teamIds as [string, string];
        const favorite = Number(teams[0].split("-").at(-1)) < Number(teams[1].split("-").at(-1)) ? 0 : 1;
        const upset = (gameIndex * 7 + index * 3) % (index % 3 + 4) === 0;
        picks[node.id] = teams[upset ? 1 - favorite : favorite];
      }
      entries.push({ id: index + 5, entrantName: name, label: name, picks, rules: { ...simulationEntries[0].rules },
        rulesSnapshot: { tiebreaker: closestChampionshipTotal }, frozenPrediction: 40 + index * 5 });
    }
  }
  if (state.preset === "exact-multiple") entries.push({
    ...entries[1], id: 5, entrantName: "Alex", entrantId: "sim-entrant-1", bracketNumber: 2, label: "Alex · Bracket 2",
  });
  for (const entry of entries) validateBracketPicks(simulationTopology, entry.picks);
  return entries;
}

export function loadSimulationPreset(preset: string, revision = 0) {
  if (!simulationPresets.some((row) => row.id === preset)) throw new Error("Unknown simulation preset.");
  let state: SimulationState = { ...initialSimulationState(), preset, revision: revision + 1 };
  let gameId = "r1-1", entryId = preset === "unique" ? 2 : preset === "watch-upset" ? 3 : 1;
  if (preset === "eliminated" || preset === "story-indirect") { state = transitionSimulation(state, "r1-1", "official_final", "sim-team-9"); gameId = "qf-1"; entryId = 2; }
  if (preset === "upset") { state = transitionSimulation(state, "r1-1", "official_final", "sim-team-9"); entryId = 2; }
  if (preset === "opposed") {
    state = prepareSimulationMatchup(state, "sf-1", 1);
    state = prepareSimulationMatchup(state, "sf-2", 1);
    gameId = "sf-1";
  }
  if (preset === "strategy-quarterfinal") {
    for (const id of ["qf-1", "qf-2", "qf-3", "qf-4"]) state = prepareSimulationMatchup(state, id, 1);
    gameId = "qf-1";
  }
  if (preset === "championship" || preset === "complete") {
    state = prepareSimulationMatchup(state, "champ", 4); gameId = "champ";
    if (preset === "complete") state = transitionSimulation(state, "champ", "official_final", "sim-team-2");
  }
  if (preset === "probability-history" || preset.startsWith("probability-placement-")) {
    for (const [id, winner] of [["r1-1", "sim-team-9"], ["r1-2", "sim-team-5"], ["r1-3", "sim-team-10"], ["r1-4", "sim-team-6"], ["qf-1", "sim-team-9"]])
      state = transitionSimulation(state, id, "official_final", winner);
    gameId = preset === "probability-placement-top2" ? "qf-3" : "qf-2";
    if (preset === "probability-placement-top3") entryId = 2;
    if (preset === "probability-placement-top2") entryId = 4;
    if (preset === "probability-placement-out") entryId = 6;
  }
  if (preset === "probability-shared") { state = prepareSimulationMatchup(state, "champ", 4); gameId = "champ"; }
  const exact = exactPresets[preset];
  if (exact) {
    ({ gameId, entryId } = exact);
    state = prepareSimulationMatchup(state, gameId, exact.feeder);
    if (exact.winner) state = transitionSimulation(state, gameId, "official_final", exact.winner);
  }
  return { state, gameId, entryId, contestLocked: true };
}

// Validate the authored fixture with the same validators as real entries.
for (const entry of simulationEntries) validateBracketPicks(simulationTopology, entry.picks);
export const simulationAvailable = (environment: string | undefined) => environment === "development";
