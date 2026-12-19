import { probabilityPercent as percent } from "./probabilityPresentation";
import type { ProbabilityResult } from "./competitionProbability";
import { implicationTeamName } from "./implicationCopy";

export type ProbabilityMetrics = Pick<Extract<ProbabilityResult, { status: "available" }>["entries"][number], "entryId" | "outright" | "shared" | "expectedShare" | "firstOrShared">[];
export function firstPlaceHistoryMetrics(entries: ProbabilityMetrics): ProbabilityMetrics {
  return entries.map(({ entryId, outright, shared, expectedShare, firstOrShared }) => ({ entryId, outright, shared, expectedShare, firstOrShared }));
}
export type ProbabilityResultState = Record<string, { winner: string; score: Record<string, unknown> | null; round?: string; roundSize?: number }>;
export type ProbabilityHistoryPoint = {
  eventId: number;
  observedAt: string;
  recordedAt: string;
  provenance: "baseline" | "recorded" | "archived_ratings" | "rating_refresh" | "reconstructed";
  inputKey?: string;
  modelVersion: string | null;
  ratingObservedAt: string | null;
  resultState: ProbabilityResultState;
  entries: ProbabilityMetrics;
};

export function probabilityHistoryLabel(point: ProbabilityHistoryPoint, previous?: ProbabilityHistoryPoint, names: Record<string,string> = {}) {
  const count = Object.keys(point.resultState).length;
  if (!previous) return count ? `Initial snapshot · ${count} games final` : "Before the first game";
  if (point.eventId === previous.eventId || JSON.stringify(point.resultState) === JSON.stringify(previous.resultState)) return "Team ratings updated";
  const changed = Object.keys(point.resultState).filter((key) => JSON.stringify(point.resultState[key]) !== JSON.stringify(previous.resultState[key]));
  const removed = Object.keys(previous.resultState).some((key) => !point.resultState[key]);
  if (removed || changed.some((key) => previous.resultState[key])) return "Result correction";
  if (changed.length === 1) {
    const winner = point.resultState[changed[0]].winner;
    return `${names[winner] ?? winner} wins`;
  }
  return `${count} games final`;
}

export function comparableProbabilityPoints(a: ProbabilityHistoryPoint, b: ProbabilityHistoryPoint) {
  return a.modelVersion === b.modelVersion && (a.inputKey && b.inputKey ? a.inputKey === b.inputKey : a.ratingObservedAt === b.ratingObservedAt) &&
    a.entries.length === b.entries.length && a.entries.every((entry) => b.entries.some((next) => next.entryId === entry.entryId));
}

export function probabilityHistoryMovers(points: ProbabilityHistoryPoint[]) {
  const previous = points.at(-2), current = points.at(-1);
  if (!previous || !current || !comparableProbabilityPoints(previous, current)) return [];
  return current.entries.flatMap((entry) => {
    const prior = previous.entries.find((row) => row.entryId === entry.entryId);
    return prior ? [{ entryId: entry.entryId, previous: prior.firstOrShared, current: entry.firstOrShared,
      delta: entry.firstOrShared - prior.firstOrShared }] : [];
  }).sort((a,b) => b.delta - a.delta);
}

/** Only compare recorded snapshots using identical rating inputs. */
export function probabilityGameChange(points: ProbabilityHistoryPoint[], gameId: string, entryId: number) {
  const latest = points.at(-1)?.resultState[gameId];
  if (!latest) return null;
  for (let index = points.length - 1; index > 0; index--) {
    const current = points[index], previous = points[index - 1];
    const changed = Object.keys(current.resultState).filter((key) => JSON.stringify(current.resultState[key]) !== JSON.stringify(previous.resultState[key]));
    if (changed.includes(gameId) && previous.resultState[gameId]) return null;
    if (changed.length !== 1 || changed[0] !== gameId || previous.resultState[gameId] || JSON.stringify(current.resultState[gameId]) !== JSON.stringify(latest) ||
      Object.keys(previous.resultState).some((key) => !current.resultState[key]) || !comparableProbabilityPoints(previous,current)) continue;
    const before = previous.entries.find((entry) => entry.entryId === entryId);
    const after = current.entries.find((entry) => entry.entryId === entryId);
    if (before && after) return { previous: before.firstOrShared, current: after.firstOrShared, reconstructed: previous.provenance === "reconstructed" || current.provenance === "reconstructed" };
  }
  return null;
}

export function probabilityHistoryStories(points: ProbabilityHistoryPoint[], labels: Map<number,string>, alive: Set<number>, teamNames: Record<string,string> = {}) {
  const latest = points.at(-1), previous = points.at(-2);
  if (!latest) return [];
  const stories: { key: string; headline: string; detail: string; gameId?: string }[] = [];
  const changed = previous ? Object.keys(latest.resultState).filter((key) =>
    JSON.stringify(latest.resultState[key]) !== JSON.stringify(previous.resultState[key])) : [];
  const gameId = changed.length === 1 && previous && !Object.keys(previous.resultState).some((key) => !latest.resultState[key]) ? changed[0] : undefined;
  const eventContext = gameId && previous ? previous.resultState[gameId]
    ? "After the official result correction"
    : `After the ${implicationTeamName(teamNames, latest.resultState[gameId].winner)} win` : "After the latest official result update";
  const movers = probabilityHistoryMovers(points);
  for (const row of [movers[0], movers.at(-1)]) {
    if (!row || Math.abs(row.delta) < .08 || stories.some((story) => story.key === `probability-${row.entryId}`)) continue;
    const name = labels.get(row.entryId);
    if (!name) continue;
    stories.push({ key: `probability-${row.entryId}`, headline: `${name}’s chance of 1st ${row.delta > 0 ? "jumped" : "fell"} to ${percent(row.current)}.`,
      detail: `${eventContext}, the estimate moved from ${percent(row.previous)} using the same team ratings.`, gameId });
  }
  const favorite = (point: ProbabilityHistoryPoint) => [...point.entries].sort((a,b) => b.firstOrShared - a.firstOrShared)[0];
  if (previous && comparableProbabilityPoints(previous,latest)) {
    const before = favorite(previous), after = favorite(latest);
    const next = latest.entries.filter((entry) => entry.entryId !== after.entryId).reduce((max,entry) => Math.max(max,entry.firstOrShared),0);
    if (before.entryId !== after.entryId && after.firstOrShared - next >= .02 && !stories.some((story) => story.key === `probability-${after.entryId}`)) {
      stories.push({ key: "probability-favorite", headline: `${labels.get(after.entryId)} has become the favorite.`, detail: `An estimated ${percent(after.firstOrShared)} chance of finishing 1st, including shared victories.` });
    }
  }
  if (previous) {
    const round = Object.values(latest.resultState).find((game) => game.round && game.roundSize &&
      Object.values(latest.resultState).filter((other) => other.round === game.round).length === game.roundSize &&
      Object.values(previous.resultState).filter((other) => other.round === game.round).length < game.roundSize)?.round;
    const beforeRound = round ? [...points].reverse().find((point) => !Object.values(point.resultState).some((game) => game.round === round)) : undefined;
    if (round && beforeRound && comparableProbabilityPoints(beforeRound, latest)) {
      const roundMover = latest.entries.map((entry) => ({
        entry, earlier: beforeRound.entries.find((prior) => prior.entryId === entry.entryId)?.firstOrShared ?? 0,
      })).sort((a,b) => (b.entry.firstOrShared-b.earlier)-(a.entry.firstOrShared-a.earlier))[0];
      if (roundMover && roundMover.entry.firstOrShared-roundMover.earlier >= .12 && !stories.some((story) => story.key === `probability-${roundMover.entry.entryId}`)) {
        stories.push({ key: "probability-round-mover", headline: `${labels.get(roundMover.entry.entryId)} gained the most in the ${round.replaceAll("_", " ")}.`,
          detail: `The chance of 1st rose from ${percent(roundMover.earlier)} to ${percent(roundMover.entry.firstOrShared)} over the round.` });
      }
    }
  }
  const initial = points[0];
  if (points.length > 2 && comparableProbabilityPoints(initial,latest)) {
    const after = favorite(latest), before = initial.entries.find((entry) => entry.entryId === after.entryId);
    if (before && before.firstOrShared < .1 && after.firstOrShared - before.firstOrShared >= .2 && !stories.some((story) => story.key === `probability-${after.entryId}` || story.key === "probability-favorite"))
      stories.push({ key: "probability-comeback", headline: `${labels.get(after.entryId)} has made a comeback.`, detail: `From ${percent(before.firstOrShared)} to ${percent(after.firstOrShared)} since the initial snapshot.` });
  }
  const longShot = latest.entries.filter((entry) => alive.has(entry.entryId) && entry.firstOrShared > 0 && entry.firstOrShared < .01).sort((a,b) => b.firstOrShared-a.firstOrShared)[0];
  if (longShot && !stories.some((story) => story.key === `probability-${longShot.entryId}`))
    stories.push({ key: "probability-longshot", headline: `${labels.get(longShot.entryId)} is still in contention.`, detail: `The estimated chance of 1st was ${percent(longShot.firstOrShared)} at the latest recorded snapshot. A legal path to first remains.` });
  return stories.slice(0,3);
}
