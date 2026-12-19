import type { EntryProbability } from "@/lib/bracket/competitionProbability";
import { placementLabel, probabilityPercent, type PlacementMetric } from "@/lib/bracket/probabilityPresentation";

const placements: PlacementMetric[] = ["firstOrShared", "top2", "top3"];

export default function PlacementProbabilityBars({ entry }: { entry: EntryProbability }) {
  return <div aria-label="Finishing position probabilities" className="space-y-1.5">
    {placements.map((metric) => {
      const value = entry[metric];
      return <div key={metric} className="grid grid-cols-[3.3rem_minmax(0,1fr)_3.6rem] items-center gap-2 text-xs">
        <span className="font-medium text-slate-300">{placementLabel[metric]}</span>
        <div className="h-2 overflow-hidden rounded-full bg-slate-700" aria-hidden="true">
          {typeof value === "number" && <div className="h-full rounded-full bg-sky-400" style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />}
        </div>
        <span className="text-right font-bold tabular-nums" title={typeof value !== "number" ? "Estimate unavailable" : undefined}>{typeof value === "number" ? probabilityPercent(value) : "—"}</span>
      </div>;
    })}
  </div>;
}
