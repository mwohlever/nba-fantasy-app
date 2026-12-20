import "server-only";
import { createHash } from "node:crypto";
import { getCurrentUser } from "@/lib/auth";
import { loadBracketImplicationCohort, frozenImplicationEntries, readImplicationEntry, type ImplicationCohort } from "../gameImplications.server";
import { bracketTopologyFromRows } from "../persistence";
import { bracketResultsFromOfficialGames } from "../scoring";
import { officialChampionshipTotal } from "../ranking";
import { bracketScoringPending } from "../resultReadiness";
import { bracketChallengeRoutes } from "../navigation";
import { bracketLiveSearch, resolveImplicationSubject } from "../liveState";
import { getContestProbability } from "../contestProbability.server";
import { readProbabilityHistory } from "../probabilityHistory.server";
import { createAssistantTools, type AssistantBracket, type AssistantSnapshot } from "./tools";
import type { ProbabilityResult } from "../competitionProbability";

function fingerprint(cohort: ImplicationCohort) {
  return createHash("sha256").update(JSON.stringify({
    detail: cohort.detail, pool: cohort.visibility.pool, subjects: [...cohort.allSubjects].sort((a,b) => a.masterBracketId.localeCompare(b.masterBracketId)),
    rows: [...cohort.rows].sort((a,b) => a.id-b.id),
  })).digest("hex");
}

/** Server-only factory for one turn. No route, mutations, draft creation, admission,
 * freezing or history capture. The caller must discard the tools after the turn. */
export async function loadBracketAssistantTools(contestId: string, context: { entryId?: number; entrantId?: string; bracketNumber?: number; game?: string } = {}, options: { skipAnalytics?: boolean; trace?: (stage: string, ms: number) => void } = {}) {
  const start = performance.now();
  const user = await getCurrentUser({ readOnly: true });
  if (!user) return { status: "unauthenticated" as const };
  options.trace?.("authentication", performance.now() - start);
  const dataStart = performance.now();
  const cohort = await loadBracketImplicationCohort(user, contestId);
  if (!cohort) return { status: "not_found" as const };
  const { detail, visibility, allSubjects } = cohort;
  if (detail.contest.status === "setup" || detail.competition.status === "setup" || !detail.games.length || !detail.teams.length) {
    return { status: "unavailable" as const, reason: "field_pending" };
  }
  const topology = bracketTopologyFromRows(detail.games.map((row) => ({
    id: row.id, game_key: row.gameKey, round_key: row.roundKey, round_order: row.roundOrder, game_order: row.gameOrder,
    source_a_team_id: row.sourceATeamId, source_a_game_id: row.sourceAGameId, source_b_team_id: row.sourceBTeamId, source_b_game_id: row.sourceBGameId,
  })));
  const results = bracketResultsFromOfficialGames(detail.games.map((row) => ({ gameId: row.gameKey, status: row.status, winnerTeamId: row.winnerTeamId })));
  const { poolReady, frozenEntries } = frozenImplicationEntries(cohort, topology);
  const pool = visibility.pool === "available" && !poolReady ? "freezing" : visibility.pool;
  async function readBrackets(source: ImplicationCohort): Promise<AssistantBracket[]> {
    if (pool === "freezing") return [];
    const subjects = source.allSubjects.filter((subject) => pool === "available" || subject.isAccountOwner || subject.isManagedByViewer);
    const entries = await Promise.all(subjects.map(async (subject) => {
      const entry = pool === "available" ? frozenEntries?.find((row) => row.id === subject.entryId) : await readImplicationEntry(source, subject, topology);
      if (!entry || "error" in entry) throw new Error("Assistant bracket is unavailable.");
      return { ...entry, ref: subject.entryId === null ? `draft:${subject.masterBracketId}` : `entry:${subject.entryId}`,
        accountOwner: subject.isAccountOwner, managed: Boolean(subject.isManagedByViewer) };
    }));
    return entries.sort((a,b) => a.ref.localeCompare(b.ref));
  }
  const brackets = await readBrackets(cohort);
  const officialTotal = officialChampionshipTotal(detail.games);
  const isCfp = detail.competition.formatKey === "cfp" && detail.competition.sportKey === "college_football";
  const calculate = !options.skipAnalytics && pool === "available" && frozenEntries;
  const [forecast, history] = await Promise.all([
    calculate && isCfp ? getContestProbability(detail, topology, results, frozenEntries, officialTotal, topology.games.map((game) => game.id))
      : Promise.resolve<ProbabilityResult>({ status: "unavailable", reason: calculate ? "too_many_games" : pool === "pre_lock" ? "pre_lock" : "snapshot_pending" }),
    calculate && isCfp ? readProbabilityHistory(contestId, frozenEntries.map((entry) => entry.id)) : Promise.resolve([]),
  ]);
  // Reauthorize and recheck the source inputs after reading picks and model data.
  // A concurrent lock, result correction, membership change or draft edit invalidates this turn.
  const initialFingerprint = fingerprint(cohort);
  async function verifyCurrent() {
    try {
      return await verifyUnchanged();
    } catch { return false; }
  }
  async function verifyUnchanged() {
    if (!user) return false;
    const reauthorized = await getCurrentUser({ readOnly: true });
    if (!reauthorized || reauthorized.id !== user.id) return false;
    const latest = await loadBracketImplicationCohort(reauthorized, contestId);
    if (!latest || fingerprint(latest) !== initialFingerprint) return false;
    if (pool === "pre_lock" && JSON.stringify(await readBrackets(latest)) !== JSON.stringify(brackets)) return false;
    return pool !== "pre_lock" || !detail.contest.lockAt || Date.parse(detail.contest.lockAt) > Date.now();
  }
  if (!await verifyCurrent()) return { status: "unavailable" as const, reason: "snapshot_changed" };
  const snapshot: AssistantSnapshot = {
    contestId, groupId: detail.group.id, format: detail.competition.formatKey, readAt: cohort.evaluatedAt.toISOString(),
    resultsVersion: createHash("sha256").update(JSON.stringify([detail.competition.topologyVersion,
      detail.games.map((game) => [game.gameKey, game.status, game.winnerTeamId, game.metadata?.bracket_official_result, game.metadata?.bracket_scoring_synced_winner])])).digest("hex"),
    pool, topology, results, officialTotal,
    teams: detail.teams.map(({ providerTeamId, displayName, abbreviation }) => ({ providerTeamId, displayName, abbreviation })),
    games: detail.games.map(({ gameKey, scheduledAt, status, winnerTeamId, metadata }) => ({
      gameKey, scheduledAt, status, scoringPending: bracketScoringPending(status, winnerTeamId, metadata),
    })),
    brackets, forecast, history, skipAnalytics: options.skipAnalytics,
  };
  const refFor = (subject: typeof allSubjects[number]) => subject.entryId === null ? `draft:${subject.masterBracketId}` : `entry:${subject.entryId}`;
  const authorizedSubjects = allSubjects.filter((subject) => brackets.some((entry) => entry.ref === refFor(subject)));
  const selected = context.entryId !== undefined || context.entrantId !== undefined
    ? authorizedSubjects.find((subject) => context.entryId !== undefined ? subject.entryId === context.entryId :
      subject.entrantId === context.entrantId && subject.bracketNumber === context.bracketNumber)
    : resolveImplicationSubject(authorizedSubjects, null, false);
  const viewedBracket = selected ? refFor(selected) : undefined;
  const tools = createAssistantTools(snapshot, { viewedBracket, game: context.game });
  options.trace?.("data_and_calculations", performance.now() - dataStart);
  // Resolve only evidence references from this authorized turn into canonical app routes.
  function linkFor(ref: string, destination: "bracket" | "insights" | "game", gameId?: string) {
    const subject = authorizedSubjects.find((row) => refFor(row) === ref);
    if (!subject) return null;
    const routes = bracketChallengeRoutes(contestId);
    const search = bracketLiveSearch("", { subject });
    if (destination === "bracket") return `${routes.bracket}?${search}`;
    if (destination === "insights") return `${routes.insights}?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(search)), view: "participant" })}`;
    if (destination === "game" && gameId && topology.games.some((game) => game.id === gameId)) {
      return `${routes.liveScores}?${bracketLiveSearch(search, { gameId, tab: "implications" })}`;
    }
    return null;
  }
  return { status: "available" as const, tools, verifyCurrent, linkFor, userId: user.id, viewedBracket, groupName: detail.group.name, competitionName: detail.competition.name };
}
