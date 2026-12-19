"use client";

import { useState } from "react";
import { probabilityChange, probabilityColor, probabilityPercent, type ContestProbability } from "@/lib/bracket/probabilityPresentation";
import { comparableProbabilityPoints, probabilityHistoryLabel } from "@/lib/bracket/probabilityHistory";
import { implicationTeamName } from "@/lib/bracket/implicationCopy";

export default function ProbabilityHistoryChart({ probability, featured, onFeatured }: {
  probability: ContestProbability; featured: number | null; onFeatured: (id: number) => void;
}) {
  const points = probability.history ?? [];
  const [hidden, setHidden] = useState<number[]>([]);
  const [index, setIndex] = useState<number | null>(null);
  if (!points.length) return null;
  const participants = [...probability.participants].sort((a,b) => a.entryId - b.entryId);
  const selected = participants.find((entry) => entry.entryId === featured) ?? participants[0];
  if (!selected) return null;
  const active = Math.min(index ?? points.length - 1, points.length - 1);
  const names = Object.fromEntries(Object.keys(probability.teamNames).map((id) => [id, implicationTeamName(probability.teamNames, id)]));
  const color = (id: number) => probabilityColor(participants.findIndex((entry) => entry.entryId === id));
  const x = (i: number) => 36 + (points.length === 1 ? 144 : i / (points.length - 1) * 288);
  const y = (chance: number) => 12 + (1 - chance) * 145;
  const chance = (i: number, id: number) => points[i].entries.find((entry) => entry.entryId === id)?.firstOrShared;
  const current = chance(active, selected.entryId);
  const previous = active > 0 ? chance(active - 1, selected.entryId) : undefined;
  const comparable = active > 0 && comparableProbabilityPoints(points[active - 1], points[active]);
  return <section aria-label="Chance of 1st Over Time" className="mt-4 min-w-0 border-t border-slate-700 pt-4">
    <h2 className="text-lg font-black">Chance of 1st Over Time</h2>
    <p className="text-xs text-slate-400">Estimated chance of being the sole winner or sharing 1st.</p>
    <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
      <label className="text-xs text-slate-300" htmlFor="history-participant">Highlight</label>
      <select id="history-participant" className="max-w-full rounded-md border border-slate-600 bg-slate-800 px-2 py-2 text-sm" value={selected.entryId} onChange={(event) => onFeatured(Number(event.target.value))}>
        {participants.map((entry) => <option key={entry.entryId} value={entry.entryId}>{entry.label}</option>)}
      </select>
      <details className="relative text-xs text-slate-300">
        <summary className="cursor-pointer py-2">Show / hide</summary>
        <div className="absolute right-0 z-10 max-h-60 w-48 overflow-auto rounded-lg border border-slate-600 bg-slate-900 p-2 shadow-xl">
          {participants.map((entry) => <label key={entry.entryId} className="flex items-center gap-2 py-1.5">
            <input type="checkbox" checked={!hidden.includes(entry.entryId) || selected.entryId === entry.entryId} disabled={selected.entryId === entry.entryId}
              onChange={() => setHidden((prior) => prior.includes(entry.entryId) ? prior.filter((id) => id !== entry.entryId) : [...prior, entry.entryId])} />
            <span style={{ color: color(entry.entryId) }}>{entry.label}</span>
          </label>)}
        </div>
      </details>
    </div>
    <svg viewBox="0 0 336 179" className="mt-2 w-full" role="group" aria-label="Historical winning estimates">
      {[0, .25, .5, .75, 1].map((value) => <g key={value}><line x1="36" x2="324" y1={y(value)} y2={y(value)} stroke="#334155" strokeDasharray="3 3" />
        <text x="30" y={y(value) + 3} textAnchor="end" fontSize="9" fill="#94a3b8">{value * 100}%</text></g>)}
      {points.map((point, i) => <g key={`${point.eventId}:${point.inputKey ?? point.recordedAt}`}>
        <line x1={x(i)} x2={x(i)} y1="12" y2="157" stroke={i === active ? "#64748b" : "transparent"} />
        {(i === 0 || i === points.length - 1 || points.length <= 7) && <text x={x(i)} y="172" textAnchor="middle" fontSize="9" fill="#94a3b8">{Object.keys(point.resultState).length}</text>}
      </g>)}
      {[...participants.filter((entry) => entry.entryId !== selected.entryId), selected].filter((entry) => entry.entryId === selected.entryId || !hidden.includes(entry.entryId)).map((entry) => {
        const coordinates = points.flatMap((_, i) => { const value = chance(i, entry.entryId); return value === undefined ? [] : [[x(i), y(value)]]; });
        const highlighted = entry.entryId === selected.entryId;
        return <g key={entry.entryId} opacity={highlighted ? 1 : .38}>
          <polyline points={coordinates.map((coord) => coord.join(",")).join(" ")} fill="none" stroke={color(entry.entryId)} strokeWidth={highlighted ? 2.8 : 1.2} />
          {coordinates.map(([cx, cy], i) => <circle key={i} cx={cx} cy={cy} r={highlighted ? 3 : 1.5} fill={color(entry.entryId)} />)}
        </g>;
      })}
      {points.map((point,i) => <rect key={`${point.eventId}:${point.inputKey ?? point.recordedAt}`} x={x(i) - Math.min(12, 144 / Math.max(1, points.length - 1))} y="4"
        width={Math.min(24, 288 / Math.max(1, points.length - 1))} height="160" fill="transparent" tabIndex={0} role="button"
        aria-label={probabilityHistoryLabel(point, points[i-1], names)} onPointerEnter={(event) => { if (event.pointerType === "mouse") setIndex(i); }}
        onClick={() => setIndex(i)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setIndex(i); } }} />)}
    </svg>
    <p className="text-center text-[10px] text-slate-400">Games officially completed</p>
    <div className="mt-2 rounded-lg bg-slate-800/70 p-3 text-sm">
      <p className="text-xs text-slate-300">{probabilityHistoryLabel(points[active], points[active-1], names)}</p>
      <p className="flex flex-wrap items-baseline gap-2 font-semibold"><span style={{ color: color(selected.entryId) }}>{selected.label}</span>
        {current !== undefined && <span className="tabular-nums">{probabilityPercent(current)}</span>}
        {comparable && previous !== undefined && current !== undefined && <span className={current >= previous ? "text-emerald-300" : "text-rose-300"}>{probabilityChange(current - previous)}</span>}
      </p>
      <p className="mt-1 text-xs text-slate-400">{new Date(points[active].provenance === "reconstructed" ? points[active].observedAt : points[active].recordedAt).toLocaleString()} · {points[active].provenance === "reconstructed" ? "Reconstructed historical estimate" : points[active].provenance === "archived_ratings" ? "Estimated with archived ratings" : points[active].provenance === "baseline" ? "Initial recorded estimate" : points[active].provenance === "rating_refresh" ? "Rating update" : "Recorded estimate"}
        {active > 0 && !comparable ? " · Rating inputs differ; change may include rating updates." : ""}</p>
    </div>
  </section>;
}
