import "server-only";
import type { AppUser } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getBracketChallengeDetail } from "./challenge.server";
import { bracketInsightVisibility } from "./insights";
import { bracketContestLockContext, type BracketContestLockContext } from "./lifecycle";
import { bracketTopologyFromRows } from "./persistence";
import { bracketResultsFromOfficialGames, bracketScoringRulesFromSnapshot, scoreBracket } from "./scoring";
import { bracketScoringPending } from "./resultReadiness";
import { officialBracketGameScore, officialChampionshipTotal } from "./ranking";
import { analyzeCompetitionScenarios, analyzeUpcomingCompetitionScenarios, type CompetitionScenarios } from "./competitionScenarios";
import { deriveGameImplications, type GameImplications } from "./gameImplications";
import { rankGamesToWatch, type WatchGame } from "./gamesToWatch";
import { resolveBracketGame, validateBracketPicks } from "./topology";
import { buildInsightsOverview, type InsightsOverview, type InsightsPerspective } from "./insightsOverview";
import type { BracketPicks } from "./types";
import { contestProbabilityPresentation, type ContestProbability } from "./probabilityPresentation";
import { getContestProbability } from "./contestProbability.server";
import { readProbabilityHistory } from "./probabilityHistory.server";

export type ImplicationSubject = {
  contestId: string; competitionId: number; entryId: number | null; masterBracketId: string;
  entrantId: string; bracketNumber: number; label: string; snapshotStatus: "frozen" | "draft" | "pending";
  entrantName: string; isAccountOwner: boolean; isManagedByViewer?: boolean;
};
export type ImplicationSelection = { entryId?: number; entrantId?: string; bracketNumber?: number };
export type ImplicationsResponse = {
  groupId: string; contestId: string; competitionId: number; subjects: ImplicationSubject[];
  subject: ImplicationSubject | null; poolState: "pre_lock" | "freezing" | "available";
  contestLock: BracketContestLockContext;
  readiness: "selection_required" | "snapshot_pending" | "field_pending" | "available";
  game: { gameId: string; bracketGameId: number; providerEventId: string | null; officialStatus: string; officialWinner: string | null; scoringPending?: boolean; officialChampionshipScore?: { homeTeamId: string; awayTeamId: string; homeScore: number; awayScore: number } } | null;
  watchGames?: WatchGame[];
  overview?: InsightsOverview;
  competitionScenarios?: CompetitionScenarios | null;
  probability?: ContestProbability;
  analysis: GameImplications | null; teamNames: Record<string, string>;
  freshness: { readAt: string; topologyVersion: number; resultsVersion: string };
};
type Entrant = { id: string; display_name: string; account_user_id: string | null; managing_user_id: string | null; is_active: boolean };
type Master = { id: string; competition_id: number; entrant_id: string; bracket_number: number; name: string | null };
type Entry = { id: number; entrant_id: string; master_bracket_id: string; locked_at: string | null;
  tiebreaker_value?: number | null; picks_snapshot: BracketPicks | null; rules_snapshot: Record<string, unknown> | null;
  bracket_entrants: Entrant | Entrant[] | null; bracket_master_brackets: Master | Master[] | null };
const one = <T,>(value: T | T[] | null): T | null => Array.isArray(value) ? value[0] ?? null : value;

/** Read-only contest cohort loader shared by Game Center and assistant tools. */
export async function loadBracketImplicationCohort(user: AppUser, contestId: string) {
  const detail = await getBracketChallengeDetail(user, contestId);
  if (!detail) return null;
  const lock = { contestStatus: detail.contest.status, contestLockAt: detail.contest.lockAt };
  const evaluatedAt = new Date();
  const contestLock = bracketContestLockContext(lock, evaluatedAt);
  const locked = contestLock.locked;
  const rowsResult = await supabaseAdmin.from("bracket_entries")
    .select("id, entrant_id, master_bracket_id, locked_at, picks_snapshot, rules_snapshot, tiebreaker_value, bracket_entrants(id, display_name, account_user_id, managing_user_id, is_active), bracket_master_brackets(id, competition_id, entrant_id, bracket_number, name)")
    .eq("contest_id", contestId).eq("competition_id", detail.competition.id);
  if (rowsResult.error) throw new Error(`Failed to load implication cohort: ${rowsResult.error.message}`);
  const rows = (rowsResult.data ?? []) as unknown as Entry[];
  const visibility = bracketInsightVisibility(lock, rows.map((row) => ({ id: Number(row.id), entrantId: row.entrant_id,
    lockedAt: row.locked_at, picks: row.picks_snapshot, rulesSnapshot: row.rules_snapshot })), evaluatedAt);
  const owns = (entrant: Entrant | null) => Boolean(entrant && (entrant.account_user_id === user.id || entrant.managing_user_id === user.id));
  const consistent = (row: Entry) => {
    const master = one(row.bracket_master_brackets);
    return master?.id === row.master_bracket_id && master.competition_id === detail.competition.id &&
      master.entrant_id === row.entrant_id && one(row.bracket_entrants)?.id === row.entrant_id;
  };
  const subjectFor = (master: Master, entrant: Entrant, row?: Entry): ImplicationSubject => ({
    contestId, competitionId: detail.competition.id, entryId: row ? Number(row.id) : null,
    masterBracketId: master.id, entrantId: entrant.id, bracketNumber: master.bracket_number,
    label: detail.contest.maxBracketsPerEntrant === 1 && !master.name ? entrant.display_name : `${entrant.display_name} · ${master.name || `Bracket ${master.bracket_number}`}`,
    entrantName: entrant.display_name, isAccountOwner: entrant.account_user_id === user.id,
    isManagedByViewer: entrant.managing_user_id === user.id,
    snapshotStatus: row?.locked_at ? row.picks_snapshot && row.rules_snapshot ? "frozen" : "pending" : locked ? "pending" : "draft",
  });
  const allSubjects = rows.filter((row) => consistent(row) && (locked || (owns(one(row.bracket_entrants)) && one(row.bracket_entrants)?.is_active)))
    .map((row) => subjectFor(one(row.bracket_master_brackets)!, one(row.bracket_entrants)!, row));
  // Existing private masters are selectable before lock, including managed entrants and unadmitted drafts.
  if (!locked) {
    const entrantsResult = await supabaseAdmin.from("bracket_entrants")
      .select("id, display_name, account_user_id, managing_user_id, is_active")
      .or(`account_user_id.eq.${user.id},managing_user_id.eq.${user.id}`).eq("is_active", true);
    if (entrantsResult.error) throw new Error(`Failed to load owned entrants: ${entrantsResult.error.message}`);
    const entrants = (entrantsResult.data ?? []) as Entrant[];
    if (entrants.length) {
      const mastersResult = await supabaseAdmin.from("bracket_master_brackets")
        .select("id, competition_id, entrant_id, bracket_number, name")
        .eq("competition_id", detail.competition.id).in("entrant_id", entrants.map((entrant) => entrant.id))
        .lte("bracket_number", detail.contest.maxBracketsPerEntrant);
      if (mastersResult.error) throw new Error(`Failed to load owned masters: ${mastersResult.error.message}`);
      for (const master of (mastersResult.data ?? []) as Master[]) {
        if (!allSubjects.some((subject) => subject.masterBracketId === master.id))
          allSubjects.push(subjectFor(master, entrants.find((entrant) => entrant.id === master.entrant_id)!));
      }
    }
  }
  return { detail, lock, evaluatedAt, contestLock, locked, rows, visibility, owns, consistent, subjectFor, allSubjects };
}

export type ImplicationCohort = NonNullable<Awaited<ReturnType<typeof loadBracketImplicationCohort>>>;

export function frozenImplicationEntries(cohort: ImplicationCohort, topology: ReturnType<typeof bracketTopologyFromRows>) {
  const { rows, visibility, consistent, subjectFor } = cohort;
  const poolReady = visibility.pool === "available" && rows.every((row) => {
    if (!consistent(row)) return false;
    try {
      bracketScoringRulesFromSnapshot(row.rules_snapshot, topology);
      validateBracketPicks(topology, row.picks_snapshot!);
      return true;
    } catch { return false; }
  });
  const frozenEntries = poolReady ? rows.map((row) => {
    const entrant = one(row.bracket_entrants)!;
    const master = one(row.bracket_master_brackets)!;
    return {
      id: Number(row.id), label: subjectFor(master, entrant, row).label,
      entrantName: entrant.display_name, bracketNumber: master.bracket_number,
      picks: row.picks_snapshot!, rules: bracketScoringRulesFromSnapshot(row.rules_snapshot, topology),
      rulesSnapshot: row.rules_snapshot, frozenPrediction: row.tiebreaker_value,
    };
  }) : null;
  return { poolReady, frozenEntries };
}

export async function readImplicationEntry(cohort: ImplicationCohort, subject: ImplicationSubject, topology: ReturnType<typeof bracketTopologyFromRows>) {
  const { rows, detail, owns } = cohort;
  if (!cohort.allSubjects.includes(subject)) return { error: "Bracket not found or private in this contest." };
  const selected = rows.find((row) => Number(row.id) === subject.entryId);
  let picks: BracketPicks = selected?.picks_snapshot ?? {};
  let rules = selected?.rules_snapshot;
  if (subject.snapshotStatus === "draft") {
    const entrant = selected ? one(selected.bracket_entrants) : null;
    if (entrant && (!owns(entrant) || !entrant.is_active)) return { error: "This draft is private." };
    const picksResult = await supabaseAdmin.from("bracket_master_picks").select("game_id, picked_team_id")
      .eq("master_bracket_id", subject.masterBracketId).eq("competition_id", detail.competition.id);
    if (picksResult.error) throw new Error(`Failed to load draft picks: ${picksResult.error.message}`);
    const keys = new Map(detail.games.map((row) => [Number(row.id), row.gameKey]));
    picks = Object.fromEntries((picksResult.data ?? []).flatMap((row) => keys.has(Number(row.game_id)) ? [[keys.get(Number(row.game_id))!, row.picked_team_id]] : []));
    rules = detail.contest.rulesSnapshot;
  }
  const viewedEntry = {
    id: subject.entryId, label: subject.label, entrantName: subject.entrantName, bracketNumber: subject.bracketNumber,
    picks, rules: bracketScoringRulesFromSnapshot(rules, topology), rulesSnapshot: rules,
    frozenPrediction: subject.snapshotStatus === "frozen" ? selected?.tiebreaker_value : null,
  };
  return viewedEntry;
}

/** Uses the same contest/active Group access boundary as existing insights. All reads; no admission or freezing. */
export async function getBracketGameImplications(user: AppUser, contestId: string, request: ImplicationSelection & { gameId?: string; watch?: boolean; overview?: InsightsPerspective }) {
  const cohort = await loadBracketImplicationCohort(user, contestId);
  if (!cohort) return null;
  const { detail, evaluatedAt, contestLock, locked, visibility, allSubjects } = cohort;
  if (detail.competition.sportKey !== "college_football" || detail.competition.formatKey !== "cfp")
    return { error: "Game implications are available for CFP only." };
  const game = request.gameId ? detail.games.find((row) => row.gameKey === request.gameId) : null;
  if (request.gameId && !game) return { error: "Game not found in this competition." };
  const subjects = allSubjects;
  const hasSelection = request.entryId !== undefined || request.entrantId !== undefined;
  const requested = request.entryId !== undefined ? subjects.find((row) => row.entryId === request.entryId)
    : request.entrantId ? subjects.find((row) => row.entrantId === request.entrantId && row.bracketNumber === request.bracketNumber) : undefined;
  const subject = requested ?? (request.watch || request.overview === "participant"
    ? subjects.find((row) => row.isAccountOwner && row.bracketNumber === 1)
      ?? subjects.find((row) => row.isAccountOwner) ?? subjects.find((row) => row.isManagedByViewer) : undefined);
  if (hasSelection && !requested) return { error: "Bracket not found or private in this contest." };
  const officialTotal = officialChampionshipTotal(detail.games);
  const gameSummary = (row: typeof detail.games[number]) => {
    const score = row.roundKey === "championship" ? officialBracketGameScore(row) : null;
    return {
      gameId: row.gameKey, bracketGameId: row.id, providerEventId: row.providerEventId, officialStatus: row.status,
      scoringPending: bracketScoringPending(row.status, row.winnerTeamId, row.metadata),
      officialWinner: row.status === "final" ? row.winnerTeamId : null,
      ...(score ? { officialChampionshipScore: score } : {}),
    };
  };
  const result: ImplicationsResponse = {
    groupId: detail.group.id, contestId, competitionId: detail.competition.id, subjects, subject: subject ?? null,
    contestLock, poolState: visibility.pool, readiness: !subject ? "selection_required" : subject.snapshotStatus === "pending" ? "snapshot_pending" : "available",
    game: game ? gameSummary(game) : null,
    analysis: null, teamNames: Object.fromEntries(detail.teams.map((team) => [team.providerTeamId, team.displayName])),
    freshness: { readAt: new Date().toISOString(), topologyVersion: detail.competition.topologyVersion,
      resultsVersion: JSON.stringify(detail.games.map((row) => [row.gameKey, row.status, row.winnerTeamId, row.metadata?.bracket_official_result, row.metadata?.bracket_scoring_synced_winner])) },
  };
  if (detail.competition.status === "setup" && detail.teams.length !== 12) {
    if ((subject && (game || request.watch)) || request.overview) result.readiness = "field_pending";
    if (result.poolState === "available") result.poolState = "freezing";
    return result;
  }
  if (visibility.pool !== "available" && (!subject || (!game && !request.watch && !request.overview) || subject.snapshotStatus === "pending")) return result;
  const topology = bracketTopologyFromRows(detail.games.map((row) => ({ id: row.id, game_key: row.gameKey,
    round_key: row.roundKey, round_order: row.roundOrder, game_order: row.gameOrder,
    source_a_team_id: row.sourceATeamId, source_a_game_id: row.sourceAGameId,
    source_b_team_id: row.sourceBTeamId, source_b_game_id: row.sourceBGameId })));
  const { poolReady, frozenEntries } = frozenImplicationEntries(cohort, topology);
  if (visibility.pool === "available" && !poolReady) result.poolState = "freezing";
  if (request.overview !== "competition" &&
      (!subject || (!game && !request.watch && !request.overview) || subject.snapshotStatus === "pending")) return result;
  const results = bracketResultsFromOfficialGames(detail.games.map((row) => ({
    gameId: row.gameKey, status: row.status, winnerTeamId: row.winnerTeamId,
  })));
  if (locked && frozenEntries && (request.overview || game) && !request.watch) {
    const conditionalIds = game ? [game.gameKey] : topology.games.map((node) => node.id);
    const forecast = await getContestProbability(detail, topology, results, frozenEntries, officialTotal, conditionalIds);
    result.probability = contestProbabilityPresentation(forecast, allSubjects, result.freshness.resultsVersion, result.teamNames);
    result.probability.history = await readProbabilityHistory(contestId, frozenEntries.map((entry) => entry.id));
  }
  const overview = (selectedEntry: Parameters<typeof buildInsightsOverview>[0]["selected"]) => buildInsightsOverview({
    context: result, perspective: request.overview!, topology, results, selected: selectedEntry, frozen: frozenEntries, officialTotal,
    games: detail.games.map((row) => ({ gameId: row.gameKey, status: row.status, scheduledAt: row.scheduledAt })),
  });
  if (request.overview === "competition") {
    result.overview = overview(null);
    return result;
  }
  if (!subject) return result;
  const viewedEntry = await readImplicationEntry(cohort, subject, topology);
  if ("error" in viewedEntry) return viewedEntry;
  const picks = viewedEntry.picks;
  if (request.overview === "participant") {
    result.overview = overview(viewedEntry);
    return result;
  }
  const analyze = (gameId: string, currentScores?: Parameters<typeof deriveGameImplications>[0]["currentScores"]) => deriveGameImplications({
    topology, gameId, results, officialTotal, subject: viewedEntry, rivals: frozenEntries, currentScores,
  });
  const scenarioInput = locked && frozenEntries && subject.entryId !== null
    ? { topology, results, entries: frozenEntries, subjectId: subject.entryId, officialTotal } : null;
  if (request.watch) {
    const upcoming = detail.games.filter((row) => row.status !== "final");
    result.watchGames = [];
    if (!upcoming.length || (!scenarioInput && !Object.values(picks).some(Boolean))) return result;
    const currentScores = new Map([viewedEntry, ...(frozenEntries ?? [])].map((entry) =>
      [entry, scoreBracket(topology, entry.picks, results, entry.rules)]));
    const currentRound = Math.min(...upcoming.map((row) => row.roundOrder));
    const resolved = upcoming.filter((row) => row.roundOrder === currentRound && resolveBracketGame(topology, row.gameKey, results).teamIds.every(Boolean));
    if (scenarioInput && frozenEntries) {
      const forecast = await getContestProbability(detail, topology, results, frozenEntries, officialTotal, resolved.map((row) => row.gameKey));
      result.probability = contestProbabilityPresentation(forecast, allSubjects, result.freshness.resultsVersion, result.teamNames);
    }
    const scenarios = scenarioInput ? analyzeUpcomingCompetitionScenarios(scenarioInput, resolved.map((row) => row.gameKey)) : null;
    const { buildBracketLiveScoresModel, getBracketLiveScoresForDetail } = await import("./liveScores.server");
    const shouldCheckProvider = resolved.some((row) => row.providerEventId &&
      (row.status === "in_progress" || !row.scheduledAt || Date.parse(row.scheduledAt) <= evaluatedAt.getTime()));
    const live = shouldCheckProvider ? await getBracketLiveScoresForDetail(detail)
      : buildBracketLiveScoresModel({ detail, providerGames: [], providerAvailable: false });
    result.watchGames = rankGamesToWatch(resolved.flatMap((row) => {
      const matchup = live.games.find((item) => item.gameKey === row.gameKey);
      return matchup ? [{
        response: { ...result, subjects: allSubjects, game: gameSummary(row), analysis: analyze(row.gameKey, currentScores),
          competitionScenarios: scenarios?.get(row.gameKey) },
        roundOrder: row.roundOrder, matchup, provider: matchup.provider.mappingState === "valid" ? matchup.provider.game ?? null : null,
      }] : [];
    }));
    return result;
  }
  if (game) {
    result.analysis = analyze(game.gameKey);
    if (scenarioInput) result.competitionScenarios = analyzeCompetitionScenarios({ ...scenarioInput, gameId: game.gameKey });
  }
  return result;
}
