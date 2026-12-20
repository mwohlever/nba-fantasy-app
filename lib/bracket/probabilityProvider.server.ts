import "server-only";
import { unstable_cache } from "next/cache";
import { probabilityModelVersion, probabilityRefreshMs, type ProbabilitySnapshot, type ProbabilitySport, type TeamProbabilityRating } from "./probabilityModel";

type ProviderRow = Record<string, unknown>;
type ProviderSnapshotResult =
  | { status: "available"; snapshot: ProbabilitySnapshot; identities: { providerId: string; school: string; sourceId?: string }[] }
  | { status: "unavailable"; reason: "not_configured" | "provider_unavailable"; failedAt?: number };

async function providerGet(sport: ProbabilitySport, path: string, params: Record<string, string>, key: string): Promise<unknown> {
  const base = sport === "college_football" ? "https://api.collegefootballdata.com" : "https://api.collegebasketballdata.com";
  const url = new URL(path, base);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    cache: "no-store", signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Probability provider HTTP ${response.status}.`);
  return response.json();
}
function rows(value: unknown): ProviderRow[] {
  if (!Array.isArray(value) || value.some((row) => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("Invalid provider list.");
  return value as ProviderRow[];
}
async function basketballGames(season: number, key: string, start: number, end: number): Promise<ProviderRow[]> {
  if (start > end) return [];
  const games = rows(await providerGet("mens_college_basketball", "/games", {
    season: String(season), status: "final", startDateRange: new Date(start).toISOString(), endDateRange: new Date(end).toISOString(),
  }, key));
  if (games.length < 3000) return games;
  if (start === end) throw new Error("Provider game limit at a single timestamp.");
  const middle = Math.floor((start + end) / 2);
  const before = await basketballGames(season, key, start, middle);
  return [...before, ...await basketballGames(season, key, middle + 1, end)];
}
function validScore(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function acquire(sport: ProbabilitySport, season: number): Promise<ProviderSnapshotResult> {
  const key = process.env.CFBD_API_KEY;
  if (!key) return { status: "unavailable", reason: "not_configured" };
  try {
    const football = sport === "college_football";
    const params: Record<string, string> = football ? { year: String(season), seasonType: "both" } : { season: String(season) };
    const now = Date.now();
    const [ratingsData, directoryData, gamesData] = await Promise.all([
      providerGet(sport, "/ratings/elo", params, key),
      providerGet(sport, football ? "/teams/fbs" : "/teams/directory", football ? { year: String(season) } : { season: String(season) }, key),
      football ? providerGet(sport, "/games", { year: String(season), seasonType: "both", classification: "fbs" }, key)
        : basketballGames(season, key, Date.UTC(season - 1, 6, 1), Math.min(now, Date.UTC(season, 6, 1) - 1)),
    ]);
    const ratings = rows(ratingsData);
    const directory = rows(football ? directoryData : (directoryData as { teams?: unknown })?.teams);
    const identities = directory.map((row) => {
      if (!Number.isSafeInteger(row.id) || typeof row.school !== "string" || !row.school) throw new Error("Invalid provider team identity.");
      return { providerId: String(row.id), school: row.school, ...(typeof row.sourceId === "string" ? { sourceId: row.sourceId } : {}) };
    });
    if (!identities.length || new Set(identities.map((row) => row.providerId)).size !== identities.length ||
        football && new Set(identities.map((row) => row.school)).size !== identities.length) throw new Error("Invalid provider team directory.");
    const teams: Record<string, TeamProbabilityRating> = {};
    for (const identity of identities) {
      const matches = ratings.filter((row) => football ? row.team === identity.school : String(row.teamId) === identity.providerId);
      const elo = matches.length === 1 ? matches[0].elo : null;
      teams[identity.providerId] = { elo: typeof elo === "number" && Number.isFinite(elo) ? elo : null, scored: 0, allowed: 0, games: 0 };
    }
    const seen = new Set<unknown>();
    for (const game of rows(gamesData)) {
      if (seen.has(game.id) || !(football ? game.completed === true : game.status === "final") ||
          football && (game.homeClassification !== "fbs" || game.awayClassification !== "fbs") ||
          !validScore(game.homePoints) || !validScore(game.awayPoints) || game.homePoints === game.awayPoints ||
          typeof game.startDate !== "string" || !(Date.parse(game.startDate) <= now)) continue;
      seen.add(game.id);
      const home = teams[String(football ? game.homeId : game.homeTeamId)];
      const away = teams[String(football ? game.awayId : game.awayTeamId)];
      if (home) { home.games++; home.scored += game.homePoints; home.allowed += game.awayPoints; }
      if (away) { away.games++; away.scored += game.awayPoints; away.allowed += game.homePoints; }
    }
    return { status: "available", snapshot: { sport, season, teams, observedAt: new Date(now).toISOString(), modelVersion: probabilityModelVersion }, identities };
  } catch (error) {
    // Keep a short shared retry interval during outages to protect the API allowance.
    console.warn("Bracket rating refresh failed", error instanceof Error && /^Probability provider HTTP \d+\.$/.test(error.message) ? error.message : "Invalid or unavailable provider data");
    return { status: "unavailable", reason: "provider_unavailable", failedAt: Date.now() };
  }
}

/** One public data snapshot per sport and season, shared across Groups. A
 * scheduled caller can warm this cache; private contest results stay outside it.
 * Only the authorized, post-lock competition read path calls it. */
const cachedAcquire = unstable_cache(acquire, ["bracket-probability-provider-recovery", probabilityModelVersion], {
  revalidate: probabilityRefreshMs / 1000,
});
// A cached failure can be retried during the day without changing the normal
// successful snapshot's 24-hour cache lifetime or hammering the free API.
const recoveryInterval = 60 * 60 * 1000;
const cachedRecovery = unstable_cache(acquire, ["bracket-probability-provider-retry", probabilityModelVersion], {
  revalidate: recoveryInterval / 1000,
});

export async function loadProbabilitySnapshot(sport: ProbabilitySport, season: number): Promise<ProviderSnapshotResult> {
  if (!process.env.CFBD_API_KEY) return { status: "unavailable", reason: "not_configured" };
  try {
    const result = await cachedAcquire(sport, season);
    if (result.status === "unavailable" && result.failedAt !== undefined && Date.now() - result.failedAt >= recoveryInterval) {
      return await cachedRecovery(sport, season);
    }
    return result;
  } catch { return { status: "unavailable", reason: "provider_unavailable" }; }
}

/** The caller supplies an explicitly verified tournament identity crosswalk. */
export function mapProbabilitySnapshot(snapshot: ProbabilitySnapshot, identities: Record<string, string>): ProbabilitySnapshot | null {
  const pairs = Object.entries(identities);
  if (!pairs.length || new Set(pairs.map(([, id]) => id)).size !== pairs.length || pairs.some(([, id]) => !Object.hasOwn(snapshot.teams, id))) return null;
  return { ...snapshot, teams: Object.fromEntries(pairs.map(([teamId, id]) => [teamId, snapshot.teams[id]])) };
}
