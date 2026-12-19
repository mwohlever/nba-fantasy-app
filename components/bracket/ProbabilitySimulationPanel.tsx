"use client";

import { useMemo } from "react";
import { canWinViaTiebreaker } from "@/lib/bracket/competitionExplanation";
import { simulationProbability, simulationTeams, type SimulationState, type SimulationRatingsState } from "@/lib/bracket/simulation";

const percent = (value: number) => value === 0 ? "0%" : value < 0.001 ? "<0.1%" : `${(value * 100).toFixed(1)}%`;
const unavailable = {
  pre_lock: "Group estimates become available after lock.",
  snapshot_pending: "Waiting for frozen brackets.",
  no_entries: "No entries are available.",
  too_many_games: "Too many games for exact analysis.",
  missing_ratings: "Ratings are unavailable.",
  stale_ratings: "Ratings are stale.",
  missing_score_model: "Championship score inputs are unavailable.",
  pending_official_score: "Waiting for the official championship score.",
};

export default function ProbabilitySimulationPanel({ state, gameId, contestLocked, previous, ratingsState }: {
  state: SimulationState; gameId: string; contestLocked: boolean; previous: SimulationState | null; ratingsState: SimulationRatingsState;
}) {
  const current = useMemo(() => simulationProbability(state, gameId, !contestLocked, ratingsState), [state, gameId, contestLocked, ratingsState]);
  const before = useMemo(() => previous ? simulationProbability(previous, gameId, !contestLocked, ratingsState).forecast : null,
    [previous, gameId, contestLocked, ratingsState]);
  const { forecast, entrants, mathematical } = current;
  const label = (id: number) => {
    const row = entrants.find((entry) => entry.id === id);
    const multiple = entrants.filter((entry) => entry.entrantName === row?.entrantName).length > 1;
    return multiple ? `${row?.entrantName} · Bracket ${row?.bracketNumber ?? 1}` : row?.entrantName;
  };
  return <section aria-label="Chance to Win simulation" className="space-y-4 rounded-xl border border-slate-700 bg-slate-900 p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="text-lg font-black">Chance to Win</h2><p className="text-xs text-slate-400">Fictional team ratings · Phase 2 calculation preview</p></div>

    </div>
    {forecast.status === "unavailable" ? <p className="text-sm text-slate-300">{unavailable[forecast.reason]}</p> : <>
      <p className="text-xs text-slate-400">{forecast.paths.toLocaleString()} legal remaining winner paths. Estimated shares of 1st place total 100%.</p>
      <div className="divide-y divide-slate-700">
        {[...forecast.entries].sort((a, b) => b.expectedShare - a.expectedShare || a.entryId - b.entryId).map((entry) => {
          const exact = mathematical?.entries.find((row) => row.entryId === entry.entryId);
          const previousEntry = before?.status === "available" ? before.entries.find((row) => row.entryId === entry.entryId) : null;
          const change = previousEntry ? (entry.expectedShare - previousEntry.expectedShare) * 100 : null;
          return <div key={entry.entryId} className="space-y-2 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0"><p className="font-bold">{label(entry.entryId)}</p>
                <p className="text-xs text-slate-400">{exact?.eliminated ? "Mathematically eliminated" : exact?.clinchedOutright ? "First place secured" :
                  canWinViaTiebreaker(exact) ? "Can win via tiebreaker" : exact?.onlyTieOnPoints && !exact.canWinOutright ? "Can only share 1st" : "First place remains possible"}</p></div>
              <div className="shrink-0 text-right"><p className="text-lg font-black tabular-nums">{percent(entry.expectedShare)}</p>
                {change !== null && Math.abs(change) >= 0.05 ? <p className={`text-xs ${change > 0 ? "text-green-300" : "text-red-300"}`}>{change > 0 ? "+" : ""}{change.toFixed(1)} pp from previous result</p> : null}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs text-slate-400">
              <span>Sole winner <strong className="block text-sm text-slate-100">{percent(entry.outright)}</strong></span>
              <span>Shared 1st <strong className="block text-sm text-slate-100">{percent(entry.shared)}</strong></span>
              <span>Chance of 1st <strong className="block text-sm text-slate-100">{percent(entry.firstOrShared)}</strong></span>
              <span>Top 2 <strong className="block text-sm text-slate-100">{entry.top2 === null ? "—" : percent(entry.top2)}</strong></span>
              <span>Top 3 <strong className="block text-sm text-slate-100">{entry.top3 === null ? "—" : percent(entry.top3)}</strong></span>
            </div>
          </div>;
        })}
      </div>
      {forecast.conditional.map((conditional) => <div key={conditional.gameId} className="space-y-2 border-t border-slate-700 pt-3">
        <h3 className="font-bold">If either team wins</h3>
        <div className="grid grid-cols-2 gap-2">{conditional.outcomes.map((outcome) => <div key={outcome.teamId} className="min-w-0 rounded-lg bg-slate-950 p-2 text-xs">
          <p className="font-bold text-slate-100">{simulationTeams.find((team) => team.providerTeamId === outcome.teamId)?.displayName}</p>
          <p className="mb-2 text-slate-400">Game win estimate {percent(outcome.probability)}</p>
          {outcome.entries.map((row) => <p key={row.entryId} className="flex items-center justify-between gap-1 py-1"><span>{label(row.entryId)}</span><strong className="tabular-nums">{percent(row.firstOrShared)}</strong></p>)}
        </div>)}</div>
        <p className="text-xs text-slate-400">Conditional chance of 1st, including shared wins.</p>
      </div>)}
    </>}
  </section>;
}
