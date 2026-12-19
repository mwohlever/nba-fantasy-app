"use client";

import { useState } from "react";
import ExpandableExplanation from "./ExpandableExplanation";
import type { InsightsOverview } from "@/lib/bracket/insightsOverview";
import { probabilityPercent, unavailableProbabilityMessage, type ContestProbability } from "@/lib/bracket/probabilityPresentation";
import { implicationTeamName } from "@/lib/bracket/implicationCopy";
import PlacementProbabilityBars from "./PlacementProbabilityBars";
import { conditionalPlacementSwing, placementPhrase } from "@/lib/bracket/probabilityPresentation";

import ProbabilityHistoryChart from "./ProbabilityHistoryChart";
import { probabilityColor as colorAt } from "@/lib/bracket/probabilityPresentation";

export function raceStatus(outlook: string | null) {
  switch (outlook) {
    case "Out of first-place contention": return { text: "Eliminated from first", color: "text-slate-400" };
    case "First place secured": return { text: "First secured", color: "text-emerald-200" };
    case "At least a share of first on points": return { text: "At least a share on points", color: "text-emerald-200" };
    case "Can win via tiebreaker":
    case "Can only share 1st": return { text: outlook, color: "text-amber-200" };
    case "Still in contention for first": return { text: "In contention", color: "text-sky-200" };
    default: return { text: outlook, color: "text-slate-300" };
  }
}


export default function ChanceToWin({ probability, competition }: {
  probability: ContestProbability;
  competition: NonNullable<InsightsOverview["competition"]>;
}) {
  const [featured, setFeatured] = useState<number | null>(null);
  const { forecast } = probability;
  if (forecast.status === "unavailable") return <section aria-label="Chance to Win" className="rounded-2xl border border-slate-700 bg-slate-900 p-4">
    <h2 className="text-lg font-black">Chance to Win</h2><p className="mt-1 text-sm text-slate-300">{unavailableProbabilityMessage(forecast.reason)}</p><ProbabilityHistoryChart probability={probability} featured={featured ?? probability.defaultEntryId} onFeatured={setFeatured} />
  </section>;
  // The color order depends only on stable frozen entry IDs, never forecast or rank order.
  const stable = [...forecast.entries].sort((a, b) => a.entryId - b.entryId);
  const labels = new Map(probability.participants.map((entry) => [entry.entryId, entry.label]));
  const chartColors = new Map(stable.map((entry, index) => [entry.entryId, colorAt(index)]));
  const ordered = [...stable].sort((a, b) => b.expectedShare - a.expectedShare || a.entryId - b.entryId);
  const selected = stable.find((entry) => entry.entryId === featured) ?? stable.find((entry) => entry.entryId === probability.defaultEntryId) ?? ordered[0];
  if (!selected) return null;
  const totalShare = stable.reduce((sum, entry) => sum + entry.expectedShare, 0);
  const segments = stable.filter((entry) => entry.expectedShare > 0).map((entry, index, positive) => ({
    entry, length: entry.expectedShare / totalShare * 100,
    start: positive.slice(0, index).reduce((sum, previous) => sum + previous.expectedShare, 0) / totalShare * 100,
  }));
  const settled = forecast.modelVersion === null;
  return <section aria-label="Chance to Win" className="min-w-0 rounded-2xl border border-slate-700 bg-slate-900 p-3 sm:p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-1">
      <h2 className="text-lg font-black">Chance to Win</h2>
      <span className="text-xs font-medium text-slate-400">{settled ? "Final standings" : "Estimated · team ratings"}</span>
    </div>
    <div className="mt-3 grid min-w-0 items-start gap-4 md:grid-cols-[minmax(0,250px)_minmax(0,1fr)]">
      <div className="mx-auto w-full max-w-[240px]">
        <div className="relative aspect-square" data-chance-chart>
          <svg viewBox="0 0 200 200" className="h-full w-full overflow-visible" role="group" aria-label="Expected share of 1st place chart">
            <circle cx="100" cy="100" r="79" stroke="#334155" strokeWidth="29" fill="none" />
            {segments.map(({ entry, length, start }) => {
              const active = selected.entryId === entry.entryId;
              return <circle key={entry.entryId} cx="100" cy="100" r="79" fill="none" pathLength="100"
                stroke={chartColors.get(entry.entryId)} strokeWidth={active ? 34 : 29}
                strokeDasharray={`${length} ${Math.max(0, 100 - length)}`} strokeDashoffset={-start}
                transform="rotate(-90 100 100)" className="cursor-pointer transition-[stroke-width] focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
                role="button" tabIndex={0} aria-pressed={active}
                aria-label={`${labels.get(entry.entryId)} · ${probabilityPercent(entry.expectedShare)} expected share`}
                onClick={() => setFeatured(entry.entryId)} onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setFeatured(entry.entryId); }
                }}><title>{labels.get(entry.entryId)} · {probabilityPercent(entry.expectedShare)}</title></circle>;
            })}
          </svg>
          <div className="pointer-events-none absolute inset-[23%] flex flex-col items-center justify-center text-center" aria-live="polite">
            <p className="max-w-full break-words text-xs font-semibold leading-tight text-slate-200">{labels.get(selected.entryId)}</p>
            <p className="my-0.5 text-3xl font-black tabular-nums leading-none text-white sm:text-4xl">{probabilityPercent(selected.expectedShare)}</p>
            <p className="text-[10px] leading-tight text-slate-400 sm:text-xs">Expected share<br />of 1st place</p>
          </div>
        </div>
        {forecast.observedAt && <p className="mt-1 text-center text-[10px] text-slate-400">Ratings retrieved {new Date(forecast.observedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
      </div>
      <div className="min-w-0"><div className="flex justify-between gap-2 border-b border-slate-700 px-1 pb-1 text-xs font-medium text-slate-400"><span>Bracket</span><span className="mr-4">Expected share</span></div>
      <ul aria-label="Chance to Win participants" className="min-w-0 divide-y divide-slate-700">
        {ordered.map((entry) => {
          const race = competition.race?.find((row) => row.entryId === entry.entryId);
          const path = competition.paths.find((row) => row.entryId === entry.entryId);
          const isSelected = selected.entryId === entry.entryId;
          const eliminated = race?.eliminated ?? false;
          const status = raceStatus(race?.outlook ?? null);
          const beneficial = forecast.conditional.flatMap((game) => {
            const placement = conditionalPlacementSwing(forecast, entry.entryId, game.gameId, eliminated);
            return placement ? [{ ...placement.better, metric: placement.metric, delta: placement.better.chance - placement.current }] : [];
          }).sort((a,b) => b.delta - a.delta)[0];
          return <li key={entry.entryId} className={isSelected ? "bg-slate-800/50 rounded-md px-1" : "px-1"}>
            <ExpandableExplanation onSummaryClick={() => setFeatured(entry.entryId)} rowClassName="py-1.5" detailClassName="pl-5 space-y-2 text-slate-300" summary={
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: chartColors.get(entry.entryId) }} />
                <span className="min-w-0 flex-1 break-words font-semibold">{labels.get(entry.entryId)}</span>
                {eliminated && <span className="text-[10px] text-slate-400">Eliminated</span>}
                <span className="shrink-0 font-bold tabular-nums">{probabilityPercent(entry.expectedShare)}</span>
              </span>}>
              <dl className="grid grid-cols-2 gap-x-2 gap-y-2 text-xs">
                <div><dt className="text-slate-400">Sole winner</dt><dd className="font-bold tabular-nums">{probabilityPercent(entry.outright)}</dd></div>
                <div><dt className="text-slate-400">Shared 1st</dt><dd className="font-bold tabular-nums">{probabilityPercent(entry.shared)}</dd></div>
                <div><dt className="text-slate-400">Chance of 1st</dt><dd className="font-bold tabular-nums">{probabilityPercent(entry.firstOrShared)}</dd></div>
                <div><dt className="text-slate-400">Expected share</dt><dd className="font-bold tabular-nums">{probabilityPercent(entry.expectedShare)}</dd></div>
              </dl>
              <PlacementProbabilityBars entry={entry} />
              {status.text && <p className={`font-semibold ${status.color}`}>{status.text}</p>}
              {race?.reason && <p>{race.reason}</p>}
              {!eliminated && race?.necessary.length ? <p>Needs {race.necessary.join(" and ")} to win to stay in contention.</p> : null}
              {!eliminated && path ? <p>One path to first on points: {path.winners.join(" → ")}.</p> : null}
              {!race?.necessary.length && beneficial && beneficial.delta >= 0.01 ? <p>A {implicationTeamName(probability.teamNames, beneficial.teamId)} win would raise the estimated chance of {placementPhrase[beneficial.metric]} to {probabilityPercent(beneficial.chance)}.</p> : null}
            </ExpandableExplanation>
          </li>;
        })}
      </ul></div>
    </div>
    <ExpandableExplanation className="mt-2 border-t border-slate-700" rowClassName="text-xs font-semibold text-slate-400" detailClassName="text-xs text-slate-300"
      summary="How these estimates work">
      <p className="mb-1">Team-strength ratings weight every legal remaining tournament outcome. Frozen picks, Group scoring and possible championship totals determine who finishes first.</p>
      <p>The chart divides shared victories equally among tied brackets, so expected shares total 100%. Each bracket’s chance of finishing first includes both sole wins (including tiebreaker wins) and shared 1st after tiebreakers. Top 2 and Top 3 include higher finishes and shared ranks. The estimates use official results and pregame team ratings; mathematical elimination remains separate.</p>
    </ExpandableExplanation>
    <ProbabilityHistoryChart probability={probability} featured={selected.entryId} onFeatured={setFeatured} />
  </section>;
}
