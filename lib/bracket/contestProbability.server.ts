import "server-only";
import { analyzeCompetitionProbability, type ProbabilityResult } from "./competitionProbability";
import type { ScenarioEntry } from "./competitionScenarios";
import type { BracketChallengeDetail } from "./challenge.server";
import { cfpMatchupVenue, probabilitySnapshotFresh, probabilityRefreshMs, type ProbabilitySnapshot } from "./probabilityModel";
import { loadProbabilitySnapshot, mapProbabilitySnapshot } from "./probabilityProvider.server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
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
  if (provider.status !== "available") return null;
  const mapping = verifiedFootballRatingMapping(teams, provider.identities);
  return Object.keys(mapping).length === teams.length ? mapProbabilitySnapshot(provider.snapshot, mapping) : null;
}

/** Called only after existing Group access and frozen cohort checks pass. No
 * Group pick content is put in the shared provider cache. */
export async function getContestProbability(detail: BracketChallengeDetail, topology: BracketTopology, results: BracketResults,
  entries: ScenarioEntry[], officialTotal: number | null, conditionalGameIds: string[]): Promise<ProbabilityResult> {
  try {
    let snapshot: ProbabilitySnapshot | null = null;
    if (entries.length && topology.games.some((game) => !results[game.id])) {
      // The history worker already persists verified, contest-specific model inputs.
      // Reuse them within the normal refresh interval, and during a provider/cache
      // failure only until the existing freshness deadline.
      const prior = await supabaseAdmin.from("bracket_probability_history")
        .select("rating_inputs").eq("contest_id", detail.contest.id)
        .not("input_key", "like", "reconstructed:%").not("rating_inputs", "is", null)
        .order("event_id", { ascending: false }).order("recorded_at", { ascending: false }).limit(1).maybeSingle();
      const archived = prior.data?.rating_inputs as ProbabilitySnapshot | undefined;
      const complete = (input: ProbabilitySnapshot | null | undefined): input is ProbabilitySnapshot =>
        Boolean(input && input.sport === "college_football" &&
          input.season === detail.competition.season && probabilitySnapshotFresh(input) &&
          detail.teams.length === Object.keys(input.teams).length &&
          detail.teams.every((team) => {
            const rating = input.teams[team.providerTeamId];
            return rating && typeof rating.elo === "number" && Number.isFinite(rating.elo) &&
              Number.isSafeInteger(rating.games) && rating.games > 0 &&
              Number.isFinite(rating.scored) && rating.scored >= 0 &&
              Number.isFinite(rating.allowed) && rating.allowed >= 0;
          }));
      const usable = complete(archived);
      if (usable && Date.now() - Date.parse(archived.observedAt) < probabilityRefreshMs) snapshot = archived;
      else {
        const current = await loadContestRatingInputs(detail.competition.season, detail.teams).catch(() => null);
        snapshot = complete(current) ? current : usable ? archived : current;
      }
    }
    const seeds = Object.fromEntries(detail.teams.map((team) => [team.providerTeamId, team.seed]));
    return analyzeCompetitionProbability({ topology, results, entries, poolState: "available", snapshot, officialTotal,
      conditionalGameIds, venue: (game, teams) => cfpMatchupVenue(game, teams, seeds) });
  } catch {
    // A forecast failure must never prevent existing bracket insights from loading.
    return { status: "unavailable", reason: "missing_ratings" };
  }
}
