import { analyzeUpcomingCompetitionScenarios } from "../competitionScenarios";
import { competitionStandingReason, necessaryWinnerReason } from "../competitionExplanation";
import type { EntryProbability, ProbabilityResult } from "../competitionProbability";
import { deriveGameImplications, type ImplicationEntry } from "../gameImplications";
import { comparableProbabilityPoints, probabilityHistoryMovers, type ProbabilityHistoryPoint } from "../probabilityHistory";
import { conditionalPlacementSwing } from "../probabilityPresentation";
import { rankBracketEntries, usesChampionshipTiebreaker } from "../ranking";
import { scoreBracket } from "../scoring";
import { orderedBracketGames, resolveBracketGame } from "../topology";
import type { BracketResults, BracketTopology } from "../types";
import { improvesCompetitionStanding } from "../insightsOverview";
import { implicationTeamName } from "../implicationCopy";

export type AssistantBracket = ImplicationEntry & {
  ref: string;
  accountOwner: boolean;
  managed: boolean;
};

export type AssistantSnapshot = {
  contestId: string;
  groupId: string;
  format: string;
  readAt: string;
  resultsVersion: string;
  pool: "pre_lock" | "freezing" | "available";
  topology: BracketTopology;
  results: BracketResults;
  officialTotal: number | null;
  teams: { providerTeamId: string; displayName: string; abbreviation: string | null }[];
  games: { gameKey: string; scheduledAt: string | null; status: string; scoringPending?: boolean }[];
  brackets: AssistantBracket[];
  forecast: ProbabilityResult;
  history: ProbabilityHistoryPoint[];
  skipAnalytics?: boolean;
};

export type AssistantQuestion =
  | { tool: "find_picks"; team?: string; game?: string; round?: string }
  | { tool: "bracket_outlook" | "paths_to_finish" | "rooting_interests"; participant?: string }
  | { tool: "game_implications"; participant?: string; game?: string }
  | { tool: "compare_brackets"; left: string; right: string }
  | { tool: "competition_standings" | "probability_movements" };

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const probabilityMetrics = (row: EntryProbability | undefined) => row ? {
  soleWinner: row.outright, sharedFirst: row.shared, first: row.firstOrShared,
  expectedShare: row.expectedShare, top2: row.top2, top3: row.top3,
} : null;

/** One immutable, already-authorized input per conversation turn. No database or provider access. */
export function createAssistantTools(snapshot: AssistantSnapshot, context: { viewedBracket?: string; game?: string } = {}) {
  const { topology, results, officialTotal, teams, games } = snapshot;
  const brackets = snapshot.pool === "available" ? snapshot.brackets : snapshot.pool === "pre_lock"
    ? snapshot.brackets.filter((entry) => entry.accountOwner || entry.managed) : [];
  const displayName = (entry: AssistantBracket) => entry.entrantName &&
    brackets.filter((other) => other.entrantName === entry.entrantName).length === 1 ? entry.entrantName : entry.label;
  const publicBracket = (entry: AssistantBracket) => ({ ref: entry.ref, name: displayName(entry), bracketNumber: entry.bracketNumber, accountOwner: entry.accountOwner, managed: entry.managed });
  const forecast: ProbabilityResult = snapshot.pool === "available" ? snapshot.forecast
    : { status: "unavailable", reason: snapshot.pool === "pre_lock" ? "pre_lock" : "snapshot_pending" };
  const ordered = orderedBracketGames(topology);
  const teamNames = Object.fromEntries(teams.map((team) => [team.providerTeamId, team.displayName]));
  const shortNames = Object.fromEntries(teams.map((team) => [team.providerTeamId, implicationTeamName(teamNames, team.providerTeamId)]));
  const teamName = (id: string) => {
    const short = shortNames[id];
    if (!short) return teamNames[id] ?? id;
    // Keep the official label when a school name would identify multiple teams.
    const ambiguous = teams.some((team) => team.providerTeamId !== id &&
      [shortNames[team.providerTeamId], team.displayName].some((name) => normalize(name) === normalize(short)));
    return ambiguous ? teamNames[id] : short;
  };
  const conversationalTeams = teams.map((team) => ({
    id: team.providerTeamId, name: teamName(team.providerTeamId),
    officialName: team.displayName, abbreviation: team.abbreviation,
  }));
  function conversationalProse(text: string) {
    // Normalize exact known team aliases only. Never shorten a participant
    // name or a team whose short name would be ambiguous in this field.
    for (const team of conversationalTeams) {
      if (team.name === team.officialName || brackets.some((entry) => normalize(displayName(entry)) === normalize(team.officialName))) continue;
      const escaped = team.officialName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"), () => team.name);
    }
    return text;
  }
  const groupReady = snapshot.pool === "available";
  const cohort = groupReady ? brackets.flatMap((entry) => entry.id === null ? [] : [{ ...entry, id: entry.id }]) : [];
  const readyGames = ordered.filter((game) => !results[game.id] && resolveBracketGame(topology, game.id, results).teamIds.every(Boolean));
  const anchor = ordered.at(-1);
  const scores = new Map((snapshot.skipAnalytics ? [] : brackets).map((entry) => [entry, scoreBracket(topology, entry.picks, results, entry.rules)]));
  const scoreFor = (entry: AssistantBracket) => scores.get(entry) ?? scores.get(brackets.find((row) => row.ref === entry.ref)!)!;
  const exactSupported = !snapshot.skipAnalytics && groupReady && snapshot.format === "cfp" && ordered.filter((game) => !results[game.id]).length <= 11;
  const scenariosBySubject = new Map<number, ReturnType<typeof analyzeUpcomingCompetitionScenarios>>();
  function scenarios(entryId: number) {
    if (!exactSupported || !anchor || !cohort.length) return null;
    let result = scenariosBySubject.get(entryId);
    if (!result) {
      result = analyzeUpcomingCompetitionScenarios({ topology, results, entries: cohort, subjectId: entryId, officialTotal },
        readyGames.length ? readyGames.map((game) => game.id) : [anchor.id], !readyGames.length);
      scenariosBySubject.set(entryId, result);
    }
    return result;
  }
  const exact = cohort[0] ? scenarios(cohort[0].id) : null;
  const current = exact?.values().next().value?.current;
  const metadata = {
    contestId: snapshot.contestId, groupId: snapshot.groupId, asOf: snapshot.readAt, resultsVersion: snapshot.resultsVersion,
    scope: snapshot.pool === "available" ? "frozen_group" : snapshot.pool === "pre_lock" ? "authorized_personal" : "snapshots_pending",
    officialResults: results, officialChampionshipTotal: officialTotal, scoringPending: games.some((game) => game.scoringPending),
    capabilities: { format: snapshot.format, exact: Boolean(current), probabilities: forecast.status === "available",
      exactUnavailableReason: current ? null : !groupReady ? "private_or_pending" : snapshot.format !== "cfp" ? "format_not_enabled" : "scenario_analysis_unavailable",
      probabilityUnavailableReason: forecast.status === "unavailable" ? snapshot.format !== "cfp" && groupReady ? "format_not_enabled" : forecast.reason : null,
      history: groupReady && snapshot.history.length > 0 },
    probabilityModel: forecast.status === "available" ? { kind: "pregame_model_estimate", observedAt: forecast.observedAt, version: forecast.modelVersion, units: "fraction_0_to_1" } : null,
  };
  const unavailable = (reason: string) => ({ status: "unavailable" as const, reason, evidence: metadata });
  const answer = <T,>(data: T) => ({ status: "available" as const, evidence: metadata, data });
  const ambiguous = (kind: string, options: unknown[]) => ({ status: "clarification_required" as const, kind, options, evidence: metadata });
  const label = (id: number) => { const entry = cohort.find((row) => row.id === id); return entry ? displayName(entry) : "Unknown bracket"; };
  function matchingBrackets(value = "my bracket") {
    const key = normalize(value);
    if (["me", "my", "mybracket", "i"].includes(key)) return brackets.filter((entry) => entry.accountOwner);
    if (["this", "thisbracket", "viewedbracket"].includes(key)) return brackets.filter((entry) => entry.ref === context.viewedBracket);
    return brackets.filter((entry) => [entry.ref, entry.label, entry.entrantName, `${entry.entrantName} Bracket ${entry.bracketNumber}`].some((name) => name && normalize(name) === key));
  }
  function matchingTeams(value: string) {
    const key = normalize(value);
    return teams.filter((team) => {
      const school = implicationTeamName(teamNames, team.providerTeamId);
      const mascot = school !== team.displayName ? team.displayName.slice(school.length).trim() : team.displayName.split(" ").slice(1).join(" ");
      return [team.providerTeamId, team.displayName, team.abbreviation, school, mascot].some((name) => name && normalize(name) === key);
    });
  }
  function resolveParticipant(value?: string) {
    const matches = matchingBrackets(value);
    return matches.length === 1 ? matches[0] : ambiguous("participant", matches.map(publicBracket));
  }
  const gameCatalog = ordered.map((node) => ({
    gameId: node.id, round: node.roundKey, scheduledAt: games.find((game) => game.gameKey === node.id)?.scheduledAt ?? null,
    status: games.find((game) => game.gameKey === node.id)?.status ?? null,
    teams: resolveBracketGame(topology, node.id, results).teamIds.map((id) => id ? { id, name: teamName(id) } : null),
  }));
  function resolveGame(value?: string) {
    const game = ordered.find((game) => game.id === (value ?? context.game));
    return game ?? ambiguous("game", gameCatalog);
  }
  function standing(entry: AssistantBracket) {
    const row = current?.entries.find((row) => row.entryId === entry.id);
    return row ? { ...row, reason: competitionStandingReason(row, label), necessaryReason: necessaryWinnerReason(row.necessaryWinners, teamName), positionsArePointsBased: true } : null;
  }
  function outlook(entry: AssistantBracket) {
    const score = scoreFor(entry);
    return { bracket: publicBracket(entry), pointsEarned: score.pointsEarned, maximumPossible: score.maxPossibleScore,
      remainingPoints: score.pointsStillAvailable, championPick: anchor ? entry.picks[anchor.id] ?? null : null,
      frozenPrediction: groupReady ? entry.frozenPrediction ?? null : null,
      championshipTiebreaker: groupReady && usesChampionshipTiebreaker(entry.rulesSnapshot),
      mathematical: standing(entry),
      estimated: forecast.status === "available" ? probabilityMetrics(forecast.entries.find((row) => row.entryId === entry.id)) : null };
  }
  function gameEvidence(entry: AssistantBracket, gameId: string) {
    const analysis = deriveGameImplications({ topology, results, gameId, subject: entry, rivals: groupReady ? cohort : null, officialTotal, currentScores: scores });
    const branches = exact?.get(gameId)?.comparison?.outcomes ?? [];
    const estimate = forecast.status === "available" ? forecast.conditional.find((game) => game.gameId === gameId) : undefined;
    return { gameId, teams: resolveBracketGame(topology, gameId, results).teamIds.map((id) => id ? teamName(id) : null),
      gameStatus: games.find((game) => game.gameKey === gameId)?.status, officialWinner: results[gameId] ?? null,
      subject: publicBracket(entry),
      scoring: { subject: analysis.subject, exposure: analysis.exposure.map(({ teamId, immediatePointsIfWinner, currentFuturePoints }) => ({ teamId, immediatePointsIfWinner, currentFuturePoints })),
        outcomes: analysis.outcomes, entryStates: analysis.entryStates, finalStandings: analysis.finalStandings },
      current: outlook(entry),
      currentGroupEstimates: forecast.status === "available" ? forecast.entries.map((row) => ({ entryId: row.entryId, name: label(row.entryId), ...probabilityMetrics(row) })) : null,
      conditional: results[gameId] ? [] : branches.map((branch) => ({ teamId: branch.teamId, team: teamName(branch.teamId), paths: branch.paths,
        mathematical: branch.entries.map((row) => ({ ...row, name: label(row.entryId), reason: competitionStandingReason(row, label, true) })),
        estimated: estimate?.outcomes.find((outcome) => outcome.teamId === branch.teamId)?.entries.map((row) => ({ entryId: row.entryId, name: label(row.entryId), ...probabilityMetrics(row) })) ?? null })),
    };
  }
  function rooting(entry: AssistantBracket) {
    return readyGames.map((game) => {
      const evidence = gameEvidence(entry, game.id);
      const eliminated = standing(entry)?.eliminated ?? false;
      const swing = conditionalPlacementSwing(forecast, entry.id, game.id, eliminated);
      const top2Swing = conditionalPlacementSwing(forecast, entry.id, game.id, eliminated, "top2");
      const top3Swing = conditionalPlacementSwing(forecast, entry.id, game.id, eliminated, "top3");
      const decisive = evidence.conditional.filter((branch) => branch.mathematical.some((row) => row.entryId === entry.id && (row.requiresThisWinner || row.newlyClinchedOutright)));
      const [left, right] = evidence.conditional.map((branch) => branch.mathematical.find((row) => row.entryId === entry.id));
      const preferredIndex = left && right ? improvesCompetitionStanding(left, right) ? 0 : improvesCompetitionStanding(right, left) ? 1 : -1 : -1;
      const preferred = preferredIndex >= 0 ? evidence.conditional[preferredIndex].teamId : null;
      const exposure = evidence.scoring.exposure.reduce((max, row) => Math.max(max, row.currentFuturePoints), 0);
      const favored = decisive.find((branch) => branch.mathematical.some((row) => row.entryId === entry.id && row.requiresThisWinner))?.teamId ?? swing?.better.teamId ?? preferred;
      const other = evidence.conditional.find((branch) => branch.teamId !== favored);
      const favorable = evidence.conditional.find((branch) => branch.teamId === favored);
      const rival = other?.estimated?.filter((row) => row.entryId !== entry.id && typeof row.first === "number").flatMap((row) => {
        const favorableChance = favorable?.estimated?.find((match) => match.entryId === row.entryId)?.first;
        return typeof favorableChance === "number" && row.first! > favorableChance ? [{ name: row.name, entryId: row.entryId, unfavorableChance: row.first!, favorableChance }] : [];
      }).sort((a,b) => (b.unfavorableChance-b.favorableChance)-(a.unfavorableChance-a.favorableChance))[0];
      const unfavorableStanding = other?.mathematical.find((row) => row.entryId === entry.id);
      return { subject: publicBracket(entry), gameId: game.id, teams: evidence.teams, scheduledAt: games.find((row) => row.gameKey === game.id)?.scheduledAt,
        originalPick: entry.picks[game.id] ?? null, necessaryOrClinchingOutcomes: decisive.map((branch) => branch.teamId),
        necessaryOutcomes: decisive.filter((branch) => branch.mathematical.some((row) => row.entryId === entry.id && row.requiresThisWinner)).map((branch) => branch.teamId),
        clinchingOutcomes: decisive.filter((branch) => branch.mathematical.some((row) => row.entryId === entry.id && row.newlyClinchedOutright)).map((branch) => branch.teamId),
        estimatedSwing: swing, top2Swing, top3Swing, mathematicalPreferredTeam: preferred, futurePointsAtRisk: exposure,
        rivalImpact: rival && favored && other && rival.unfavorableChance - rival.favorableChance >= .08 ? { ...rival, favorableTeam: favored, unfavorableTeam: other.teamId } : null,
        unfavorableElimination: unfavorableStanding?.newlyEliminated && other ? { teamId: other.teamId, reason: unfavorableStanding.reason } : null,
        priority: decisive.length ? 3 : preferred || swing && swing.swing >= .08 ? 2 : exposure > 0 ? 1 : 0 };
    }).filter((row) => row.priority > 0 || (row.top2Swing?.swing ?? 0) > 0 || (row.top3Swing?.swing ?? 0) > 0).sort((a,b) => b.priority-a.priority || (b.estimatedSwing?.swing ?? 0)-(a.estimatedSwing?.swing ?? 0) || b.futurePointsAtRisk-a.futurePointsAtRisk);
  }
  function historyContext(point: ProbabilityHistoryPoint | undefined) {
    return point ? { observedAt: point.observedAt, provenance: point.provenance, modelVersion: point.modelVersion,
      ratingObservedAt: point.ratingObservedAt, resultState: point.resultState } : null;
  }
  function run(question: AssistantQuestion) {
    if (snapshot.skipAnalytics) return unavailable("analysis_not_requested");
    if (!question || typeof question !== "object" || !validToolInput(question)) return unavailable("invalid_tool_arguments");
    if (snapshot.pool === "freezing") return unavailable("snapshot_pending");
    switch (question.tool) {
      case "find_picks": {
        const matches = question.team ? matchingTeams(question.team) : [];
        if (question.team && matches.length !== 1) return ambiguous("team", matches);
        const team = matches[0];
        const selectedGame = question.game ?? (question.round ? undefined : context.game);
        if (selectedGame && !ordered.some((game) => game.id === selectedGame)) return unavailable("unknown_game");
        const relevant = ordered.filter((game) => (!selectedGame || game.id === selectedGame) && (!question.round || normalize(game.roundKey) === normalize(question.round)));
        if (!relevant.length) return unavailable("unknown_round");
        return answer({ team: team ? teamName(team.providerTeamId) : null, games: relevant.map((game) => ({ gameId: game.id, round: game.roundKey,
          officialMatchup: resolveBracketGame(topology, game.id, results).teamIds.map((id) => id ? teamName(id) : null),
          picks: brackets.flatMap((entry) => {
            const picked = entry.picks[game.id];
            return picked && (!team || picked === team.providerTeamId) ? [{ bracket: publicBracket(entry), teamId: picked, team: teamName(picked), predictedMatchup: resolveBracketGame(topology, game.id, entry.picks).teamIds.map((id) => id ? teamName(id) : null), pickStatus: scores.get(entry)?.breakdown.find((row) => row.gameId === game.id)?.status }] : [];
          }) })) });
      }
      case "competition_standings": {
        if (!groupReady) return unavailable("pre_lock");
        return answer(rankBracketEntries(cohort, officialTotal, (entry) => ({ points: scoreFor(entry).pointsEarned,
          frozenPrediction: entry.frozenPrediction, rules: entry.rulesSnapshot }), (a,b) => a.id-b.id)
          .map(({ row, rank }) => ({ rank, ...outlook(brackets.find((entry) => entry.ref === row.ref)!) })));
      }
      case "probability_movements":
        if (!groupReady) return unavailable("pre_lock");
        if (!snapshot.history.length) return unavailable("history_unavailable");
        {
          const previous = snapshot.history.at(-2), latest = snapshot.history.at(-1);
          return answer({ movers: probabilityHistoryMovers(snapshot.history).map((row) => ({ ...row, name: label(row.entryId) })),
            comparable: Boolean(previous && latest && comparableProbabilityPoints(previous, latest)),
            previous: historyContext(previous), current: historyContext(latest), metric: "chance_of_first_including_shared", scope: "latest_recorded_snapshot_pair" });
        }
      case "compare_brackets": {
        const a = resolveParticipant(question.left), b = resolveParticipant(question.right);
        if ("status" in a) return a;
        if ("status" in b) return b;
        const differences = ordered.filter((game) => (a.picks[game.id] ?? null) !== (b.picks[game.id] ?? null)).map((game) => ({
          gameId: game.id, round: game.roundKey, leftPick: a.picks[game.id] ?? null, rightPick: b.picks[game.id] ?? null,
          officialWinner: results[game.id] ?? null,
        }));
        return answer({ left: outlook(a), right: outlook(b), differingPicks: differences, matchingSelections: ordered.filter((game) => a.picks[game.id] && a.picks[game.id] === b.picks[game.id]).length,
          bothUnmade: ordered.filter((game) => !a.picks[game.id] && !b.picks[game.id]).length,
          finalPointsHeadToHead: a.id !== null ? scenarios(a.id)?.values().next().value?.current.headToHead.find((row) => row.entryId === b.id) ?? null : null,
          jointFirstPlaceTie: "not_calculated" });
      }
      case "bracket_outlook":
      case "paths_to_finish":
      case "game_implications":
      case "rooting_interests": {
        const entry = resolveParticipant(question.participant);
        if ("status" in entry) return entry;
        if (question.tool === "bracket_outlook") return answer(outlook(entry));
        if (question.tool === "paths_to_finish") return current ? answer({ ...outlook(entry), examplePathScope: "first_on_points", remainingGameCount: ordered.filter((game) => !results[game.id]).length, rootingInterests: rooting(entry), exactTop2AndTop3Paths: "not_calculated" }) : unavailable("exact_scenarios_unavailable");
        if (question.tool === "game_implications") {
          const game = resolveGame(question.game);
          return "status" in game ? game : answer(gameEvidence(entry, game.id));
        }
        return answer(rooting(entry));
      }
      default: return unavailable("unsupported_tool");
    }
  }
  return { metadata, participants: brackets.map(publicBracket), teams, conversationalTeams, teamName, conversationalProse, games: gameCatalog, matchingTeams, run };
}

/** Runtime allowlist for future model tool calls. Scope is fixed by the server factory. */
function validToolInput(question: AssistantQuestion) {
  const keys: Record<AssistantQuestion["tool"], string[]> = {
    find_picks: ["team", "game", "round"], bracket_outlook: ["participant"], paths_to_finish: ["participant"],
    rooting_interests: ["participant"], game_implications: ["participant", "game"], compare_brackets: ["left", "right"],
    competition_standings: [], probability_movements: [],
  };
  if (!Object.hasOwn(keys, question.tool)) return false;
  return Object.entries(question).every(([key, value]) => key === "tool" ||
    keys[question.tool].includes(key) && typeof value === "string" && value.length > 0 && value.length <= 200) &&
    (question.tool !== "compare_brackets" || typeof question.left === "string" && typeof question.right === "string");
}
