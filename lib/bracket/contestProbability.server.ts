import "server-only";
import { analyzeCompetitionProbability, type ProbabilityResult } from "./competitionProbability";
import type { ScenarioEntry } from "./competitionScenarios";
import type { BracketChallengeDetail } from "./challenge.server";
import { cfpMatchupVenue, type ProbabilitySnapshot } from "./probabilityModel";
import { loadProbabilitySnapshot, mapProbabilitySnapshot } from "./probabilityProvider.server";
import { implicationTeamName } from "./implicationCopy";
import type { BracketResults, BracketTopology } from "./types";

/** CFBD's FBS team IDs correspond to ESPN IDs. Verify the school as well,
 * so an ambiguous name or conflicting ID never silently substitutes a team. */
export function verifiedFootballRatingMapping(teams: Pick<BracketChallengeDetail["teams"][number], "providerTeamId" | "displayName">[], identities: { providerId: string; school: string }[]) {
  const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const names = Object.fromEntries(teams.map((team) => [team.providerTeamId, team.displayName]));
  const mapping: Record<string, string> = {};
  for (const team of teams) {
    const match = identities.find((identity) => identity.providerId === team.providerTeamId);
    const school = implicationTeamName(names, team.providerTeamId);
    if (match && normalized(match.school) === normalized(school)) mapping[team.providerTeamId] = match.providerId;
  }
  return mapping;
}

export async function loadContestRatingInputs(season: number, teams: Pick<BracketChallengeDetail["teams"][number], "providerTeamId" | "displayName">[]) {
  const provider = await loadProbabilitySnapshot("college_football", season);
  return provider.status === "available"
    ? mapProbabilitySnapshot(provider.snapshot, verifiedFootballRatingMapping(teams, provider.identities)) : null;
}

/** Called only after existing Group access and frozen cohort checks pass. No
 * Group pick content is put in the shared provider cache. */
export async function getContestProbability(detail: BracketChallengeDetail, topology: BracketTopology, results: BracketResults,
  entries: ScenarioEntry[], officialTotal: number | null, conditionalGameIds: string[]): Promise<ProbabilityResult> {
  try {
    let snapshot: ProbabilitySnapshot | null = null;
    if (entries.length && topology.games.some((game) => !results[game.id])) {
      snapshot = await loadContestRatingInputs(detail.competition.season, detail.teams);
    }
    const seeds = Object.fromEntries(detail.teams.map((team) => [team.providerTeamId, team.seed]));
    return analyzeCompetitionProbability({ topology, results, entries, poolState: "available", snapshot, officialTotal,
      conditionalGameIds, venue: (game, teams) => cfpMatchupVenue(game, teams, seeds) });
  } catch {
    // A forecast failure must never prevent existing bracket insights from loading.
    return { status: "unavailable", reason: "missing_ratings" };
  }
}
