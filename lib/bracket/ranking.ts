export const closestChampionshipTotal = "closest_championship_total";

export function usesChampionshipTiebreaker(rules: Record<string, unknown> | null | undefined) {
  return rules?.tiebreaker === closestChampionshipTotal;
}

type ChampionshipGame = {
  roundKey: string;
  status: string;
  winnerTeamId: string | null;
  metadata?: Record<string, unknown> | null;
};

export function isBracketScore(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function officialBracketGameScore(game: Omit<ChampionshipGame, "roundKey">) {
  if (game.status !== "final" || !game.winnerTeamId) return null;
  const official = game.metadata?.bracket_official_result;
  if (!official || typeof official !== "object") return null;
  const { home_score, away_score, home_team_id, away_team_id, completed } = official as Record<string, unknown>;
  if (completed !== true || !isBracketScore(home_score) || !isBracketScore(away_score) ||
      !Number.isSafeInteger(home_score + away_score) || home_score === away_score ||
      typeof home_team_id !== "string" || !home_team_id || typeof away_team_id !== "string" || !away_team_id ||
      home_team_id === away_team_id || game.winnerTeamId !== (home_score > away_score ? home_team_id : away_team_id)) {
    return null;
  }
  return { homeTeamId: home_team_id, awayTeamId: away_team_id, homeScore: home_score, awayScore: away_score };
}

export function officialChampionshipTotal(games: ChampionshipGame[]): number | null {
  const championships = games.filter((game) => game.roundKey === "championship");
  const score = championships.length === 1 ? officialBracketGameScore(championships[0]) : null;
  return score ? score.homeScore + score.awayScore : null;
}

/** Stable display order within shared ranks, with standard competition ranking. */
export function rankBracketEntries<T>(
  rows: T[],
  officialTotal: number | null,
  scoring: (row: T) => { points: number; frozenPrediction?: number | null; rules?: Record<string, unknown> | null },
  compareDisplay: (a: T, b: T) => number,
) {
  const ranked = rows.map((row) => {
    const { points, frozenPrediction, rules } = scoring(row);
    const distance = officialTotal !== null && usesChampionshipTiebreaker(rules) &&
      isBracketScore(frozenPrediction) && frozenPrediction <= 999
      ? Math.abs(frozenPrediction - officialTotal) : null;
    return { row, points, distance };
  }).sort((a, b) => {
    const points = b.points - a.points;
    if (points) return points;
    if (a.distance !== b.distance) {
      if (a.distance === null) return 1;
      if (b.distance === null) return -1;
      return a.distance - b.distance;
    }
    return compareDisplay(a.row, b.row);
  });

  let rank = 0;
  return ranked.map(({ row, points, distance }, index) => {
    const prior = ranked[index - 1];
    if (!prior || prior.points !== points || prior.distance !== distance) rank = index + 1;
    return { row, rank, tiebreakerDistance: distance };
  });
}
