import type { BracketGame } from "./types";

export type ProbabilitySport = "college_football" | "mens_college_basketball";
export const probabilityModelVersion = "cfbd-elo-2026-12-v1";
export const probabilityRefreshMs = 24 * 60 * 60 * 1000;
export const probabilityMaxAgeMs = 36 * 60 * 60 * 1000;

const coefficients = {
  college_football: { slope: 0.4359739035767191, home: 0.3698985807821351, priorPoints: 28, residualLow: -20.9375, residualHigh: 22.02916666666667 },
  mens_college_basketball: { slope: 0.47856915609541395, home: 0.6806094369752718, priorPoints: 72, residualLow: -24.874840357599, residualHigh: 20.99443561208267 },
} as const;

export type TeamProbabilityRating = {
  elo: number | null;
  scored: number;
  allowed: number;
  games: number;
};
export type ProbabilitySnapshot = {
  sport: ProbabilitySport;
  season: number;
  observedAt: string;
  modelVersion: typeof probabilityModelVersion;
  teams: Record<string, TeamProbabilityRating>;
};
export type MatchupVenue = { kind: "neutral" } | { kind: "home"; teamId: string };
export type ChampionshipScoreDistribution = { mass: (minimum: number, maximum: number) => number };

const logistic = (x: number) => 1 / (1 + Math.exp(-x));

export function probabilitySnapshotFresh(snapshot: ProbabilitySnapshot, now = Date.now()) {
  const age = now - Date.parse(snapshot.observedAt);
  return snapshot.modelVersion === probabilityModelVersion && Number.isFinite(age) && age >= 0 && age <= probabilityMaxAgeMs;
}

/** The first team's chance. Venue must identify the actual host or a neutral site. */
export function matchupProbability(snapshot: ProbabilitySnapshot, teams: readonly [string, string], venue: MatchupVenue | undefined) {
  const first = snapshot.teams[teams[0]]?.elo, second = snapshot.teams[teams[1]]?.elo;
  if (typeof first !== "number" || !Number.isFinite(first) || typeof second !== "number" || !Number.isFinite(second) || !venue ||
      venue.kind === "home" && !teams.includes(venue.teamId) || teams[0] === teams[1]) return null;
  const model = coefficients[snapshot.sport];
  const home = venue.kind === "neutral" ? 0 : venue.teamId === teams[0] ? 1 : -1;
  const value = logistic(model.slope * (first - second) / 100 + model.home * home);
  // Reject unusable numerical extremes rather than making a legal outcome impossible.
  return value > 0 && value < 1 ? value : null;
}

/** A smooth discrete positive-total distribution. Logistic tails approximate the
 * historical pooled 10th/90th residual percentiles from the Phase 1 backtest.
 * Truncation at total 1 retains the ranking engine's positive-total support. */
export function championshipScoreDistribution(snapshot: ProbabilitySnapshot, teams: readonly [string, string]): ChampionshipScoreDistribution | null {
  const model = coefficients[snapshot.sport];
  const ratings = teams.map((id) => snapshot.teams[id]);
  if (ratings.some((r) => !r || !Number.isSafeInteger(r.games) || r.games <= 0 ||
      !Number.isFinite(r.scored) || r.scored < 0 || !Number.isFinite(r.allowed) || r.allowed < 0)) return null;
  const expected = ratings.reduce((sum, r) => sum +
    (r.scored + r.allowed + 10 * model.priorPoints) / (r.games + 5), 0) / 2;
  const center = expected + (model.residualLow + model.residualHigh) / 2;
  const scale = (model.residualHigh - model.residualLow) / (2 * Math.log(9));
  const cdf = (x: number) => logistic((x - center) / scale);
  const survival = (x: number) => logistic((center - x) / scale);
  const normalization = survival(0.5);
  return {
    mass(minimum, maximum) {
      const lo = Math.max(1, minimum) - 0.5;
      const hi = maximum === Infinity ? Infinity : maximum + 0.5;
      if (hi <= lo) return 0;
      const mass = lo > center ? survival(lo) - survival(hi) : cdf(hi) - cdf(lo);
      return mass / normalization;
    },
  };
}

/** CFP uses the higher seed's campus in round one, then neutral bowl sites.
 * Other tournament formats supply explicit venue metadata to matchupProbability. */
export function cfpMatchupVenue(game: BracketGame, teams: readonly [string, string], seeds: Record<string, number>): MatchupVenue | undefined {
  if (game.roundKey === "first_round") {
    const a = seeds[teams[0]], b = seeds[teams[1]];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1 || a === b) return undefined;
    return { kind: "home", teamId: a < b ? teams[0] : teams[1] };
  }
  if (["quarterfinal", "semifinal", "championship"].includes(game.roundKey)) return { kind: "neutral" };
  return undefined;
}
