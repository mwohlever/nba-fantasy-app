export function bracketChallengeRoutes(contestId: string) {
  const contest = `/bracket-challenge/${encodeURIComponent(contestId)}`;
  return {
    home: "/bracket-challenge",
    leaderboard: contest,
    bracket: `${contest}/bracket`,
    liveScores: `${contest}/live`,
    insights: `${contest}/insights`,
  };
}

export function bracketEntrantProfileHref(entrantId: string, contestId?: string | null) {
  const params = new URLSearchParams({ entrantId });
  if (contestId) params.set("contestId", contestId);
  return `/profile/bracket?${params.toString()}`;
}

export function resolveAuthorizedBracketContestId(requestedId: string | null, activeGroupContestIds: string[]) {
  return requestedId && activeGroupContestIds.includes(requestedId) ? requestedId : null;
}

export type BracketNavigationCompetition = {
  competition: { id: number; season: number; status: string; startsAt: string | null };
  contest: { contestId: string; contestStatus: string } | null;
};

/** Prefer active challenges, keeping historical visits in the history for later. */
export function resolveBracketContest(
  competitions: BracketNavigationCompetition[],
  history: string[],
  explicitId: string | null = null,
  now = new Date(),
) {
  const accessible = competitions.filter((item) => item.contest !== null);
  const byId = new Map(accessible.map((item) => [item.contest!.contestId, item]));
  if (explicitId && byId.has(explicitId)) return explicitId;
  const active = accessible.filter(({ competition, contest }) =>
    competition.status !== "final" && competition.status !== "setup" &&
    ["open", "locked", "in_progress"].includes(contest!.contestStatus));
  const candidates = active.length ? active : accessible;
  const ids = new Set(candidates.map((item) => item.contest!.contestId));
  const underway = (item: BracketNavigationCompetition) => item.contest?.contestStatus === "in_progress" || item.contest?.contestStatus === "locked" ||
    Boolean(item.competition.startsAt && Date.parse(item.competition.startsAt) <= now.getTime());
  return history.find((id) => ids.has(id)) ?? [...candidates].sort((a, b) =>
    (active.length ? Number(underway(b)) - Number(underway(a)) : 0) || b.competition.season - a.competition.season ||
    (b.competition.startsAt ?? "").localeCompare(a.competition.startsAt ?? "") ||
    b.competition.id - a.competition.id ||
    a.contest!.contestId.localeCompare(b.contest!.contestId))[0]?.contest?.contestId ?? null;
}

export type BracketDestination = Exclude<keyof ReturnType<typeof bracketChallengeRoutes>, "home">;

export function bracketDestination(value: string | null): BracketDestination | null {
  return value === "leaderboard" || value === "bracket" || value === "liveScores" || value === "insights" ? value : null;
}

export function unresolvedBracketHref(destination: BracketDestination, search = "") {
  const previous = new URLSearchParams(search);
  const next = new URLSearchParams({ destination });
  if (previous.has("contestId")) {
    for (const key of ["contestId", "entryId", "entrantId", "bracket", "bracketNumber"]) {
      const value = previous.get(key);
      if (value) next.set(key, value);
    }
  }
  return "/bracket-challenge?" + next;
}
