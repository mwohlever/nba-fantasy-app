import type { ProbabilityResult } from "./competitionProbability";
import type { ImplicationSubject } from "./gameImplications.server";

export type ProbabilityParticipant = { entryId: number; label: string };
export type ContestProbability = {
  forecast: ProbabilityResult;
  history?: import("./probabilityHistory").ProbabilityHistoryPoint[];
  participants: ProbabilityParticipant[];
  defaultEntryId: number | null;
  resultsVersion: string;
  teamNames: Record<string, string>;
};

export function contestProbabilityPresentation(forecast: ProbabilityResult, subjects: ImplicationSubject[], resultsVersion: string, teamNames: Record<string, string>): ContestProbability {
  const frozen = subjects.filter((subject) => subject.entryId !== null && subject.snapshotStatus === "frozen");
  const preferred = frozen.find((row) => row.isAccountOwner && row.bracketNumber === 1) ??
    frozen.find((row) => row.isAccountOwner) ?? frozen.find((row) => row.isManagedByViewer);
  return { forecast, resultsVersion, teamNames, defaultEntryId: preferred?.entryId ?? null,
    participants: frozen.map((row) => ({ entryId: row.entryId!,
      label: frozen.filter((other) => other.entrantId === row.entrantId).length > 1 ? row.label : row.entrantName })) };
}

export function probabilityPercent(value: number) {
  if (value <= 0) return "0%";
  if (value >= 1) return "100%";
  if (value < 0.001) return "<0.1%";
  if (value > 0.999) return ">99.9%";
  return `${(value * 100).toFixed(1).replace(/\.0$/, "")}%`;
}

export function probabilityChange(value: number) {
  const delta = value * 100;
  if (Math.abs(delta) < 1e-8) return "No change";
  const sign = delta > 0 ? "+" : "−";
  return Math.abs(delta) < 0.1 ? `${sign}<0.1 pp` : `${sign}${Math.abs(delta).toFixed(1).replace(/\.0$/, "")} pp`;
}

export function unavailableProbabilityMessage(reason: Extract<ProbabilityResult, { status: "unavailable" }>["reason"]) {
  switch (reason) {
    case "pre_lock": return "Winning estimates open at contest lock.";
    case "snapshot_pending": return "Waiting for the Group’s frozen brackets.";
    case "no_entries": return "No entries are available.";
    case "pending_official_score": return "Waiting for the official championship score.";
    case "stale_ratings": return "Team ratings need an update.";
    default: return "Winning estimates are temporarily unavailable.";
  }
}

const colors = ["#38bdf8", "#fb923c", "#a78bfa", "#34d399", "#f472b6", "#facc15", "#f87171", "#22d3ee", "#a3e635", "#818cf8", "#2dd4bf", "#e879f9", "#fbbf24", "#60a5fa"];
export const probabilityColor = (index: number) => colors[index] ?? `hsl(${Math.round(index * 137.508) % 360} 70% 60%)`;

export type PlacementMetric = "firstOrShared" | "top2" | "top3";
export const placementLabel: Record<PlacementMetric, string> = { firstOrShared: "1st", top2: "Top 2", top3: "Top 3" };
export const placementPhrase: Record<PlacementMetric, string> = { firstOrShared: "1st", top2: "a top-two finish", top3: "a top-three finish" };

/** Only the exact scenario result can establish elimination. A small or zero
 * weighted first-place estimate alone never switches the participant's focus. */
export function placementFocus(entry: import("./competitionProbability").EntryProbability, eliminated: boolean): PlacementMetric | null {
  if (!eliminated) return "firstOrShared";
  if (typeof entry.top2 === "number" && entry.top2 > 0) return "top2";
  if (typeof entry.top3 === "number" && entry.top3 > 0) return "top3";
  return null;
}

export function conditionalPlacementSwing(forecast: ProbabilityResult | undefined, entryId: number | null, gameId: string, eliminated: boolean, requestedMetric?: PlacementMetric) {
  if (forecast?.status !== "available" || entryId === null) return null;
  const entry = forecast.entries.find((row) => row.entryId === entryId);
  const focus = entry && (requestedMetric ?? placementFocus(entry, eliminated));
  if (!entry || !focus) return null;
  const outcomes = forecast.conditional.find((game) => game.gameId === gameId)?.outcomes;
  function swingFor(metric: PlacementMetric) {
    const current = entry?.[metric];
    if (typeof current !== "number" || current <= 0 && eliminated) return null;
    const chances = outcomes?.flatMap((outcome) => {
      const chance = outcome.entries.find((row) => row.entryId === entryId)?.[metric];
      return typeof chance === "number" ? [{ teamId: outcome.teamId, chance }] : [];
    }).sort((a,b) => b.chance-a.chance);
    if (chances?.length !== 2) return null;
    return { metric, current, better: chances[0], worse: chances[1], swing: chances[0].chance-chances[1].chance };
  }
  const primary = swingFor(focus);
  if (requestedMetric) return primary;
  // If second place is technically possible but this game barely affects it,
  // a substantial third-place swing is a more useful rooting interest.
  if (eliminated && focus === "top2" && (primary?.swing ?? 0) < .08) {
    const third = swingFor("top3");
    if (third && third.swing > (primary?.swing ?? 0)) return third;
  }
  return primary;
}
