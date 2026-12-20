import { createAssistantTools } from "./tools";
import type { AssistantPageContext, AssistantPanelContext } from "./presentation";
import { simulationEntriesFor, simulationForecast, simulationProbabilityHistory, simulationMatchup, simulationTeams, simulationTopology, type SimulationState, type SimulationRatingsState } from "../simulation";

export function simulationAssistantContext(state: SimulationState, locked: boolean, ratings: SimulationRatingsState, page: AssistantPageContext, skipAnalytics = false) {
  const entries = simulationEntriesFor(state).map((entry) => ({
    ...entry, ref: `entry:${entry.id}`, accountOwner: (entry.entrantId ?? `sim-entrant-${entry.id}`) === "sim-entrant-1", managed: entry.id === 3,
  }));
  const championship = state.results.champ ? simulationMatchup(state, "champ").provider : null;
  const total = championship ? championship.homeTeam.score! + championship.awayTeam.score! : null;
  const game = page.selection.game;
  const viewedBracket = `entry:${page.selection.entryId ?? 1}`;
  const tools = createAssistantTools({
    groupId: page.groupId, contestId: page.contestId, format: "cfp", readAt: new Date().toISOString(), resultsVersion: String(state.revision),
    pool: locked ? "available" : "pre_lock", topology: simulationTopology, results: state.results, officialTotal: total,
    teams: simulationTeams, games: simulationTopology.games.map((node) => ({ gameKey: node.id, scheduledAt: null, status: state.results[node.id] ? "final" : state.phases[node.id] === "live" ? "in_progress" : "scheduled" })),
    brackets: entries, skipAnalytics, forecast: skipAnalytics ? { status: "unavailable", reason: "snapshot_pending" } : simulationForecast(state, simulationTopology.games.map((node) => node.id), !locked, ratings),
    history: !skipAnalytics && locked && state.historyFrames ? simulationProbabilityHistory(state) : [],
  }, { viewedBracket, game });
  const viewed = tools.participants.find((entry) => entry.ref === viewedBracket);
  const matchup = tools.games.find((row) => row.gameId === game);
  const meta: AssistantPanelContext = {
    groupId: page.groupId, contestId: page.contestId, privacyKey: JSON.stringify([locked, state.preset ?? "default", tools.participants.map((row) => row.ref)]),
    groupName: page.groupId === "simulation-group" ? "Simulation Group" : "Another fictional Group",
    competitionName: "CFP Simulator", viewedName: viewed?.name ?? null, viewedIsOwner: Boolean(viewed?.accountOwner),
    ownCount: tools.participants.filter((row) => row.accountOwner).length, hasOthers: tools.participants.some((row) => !row.accountOwner && !row.managed),
    scope: tools.metadata.scope as AssistantPanelContext["scope"], exact: tools.metadata.capabilities.exact, probabilities: tools.metadata.capabilities.probabilities,
    history: tools.metadata.capabilities.history, hasOfficialResults: Object.keys(state.results).length > 0,
    hasUpcoming: tools.games.some((row) => row.status !== "final" && row.teams.every(Boolean)),
    gameLabel: matchup?.teams.every(Boolean) ? matchup.teams.map((team) => team!.name).join(" vs. ") : null, gameFinal: matchup?.status === "final",
  };
  return { tools, meta, viewedBracket };
}
