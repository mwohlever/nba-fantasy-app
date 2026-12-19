import type { ProbabilityResult } from "./competitionProbability";
import type { ImplicationSubject } from "./gameImplications.server";

export type ProbabilityParticipant = { entryId: number; label: string };
export type ContestProbability = {
  forecast: ProbabilityResult;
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
    participants: forecast.status === "available" ? frozen.map((row) => ({ entryId: row.entryId!,
      label: frozen.filter((other) => other.entrantId === row.entrantId).length > 1 ? row.label : row.entrantName })) : [] };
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
