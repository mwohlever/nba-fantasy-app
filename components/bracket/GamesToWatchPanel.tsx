"use client";

import Link from "next/link";
import { useState } from "react";
import type { ImplicationSubject } from "@/lib/bracket/gameImplications.server";
import type { WatchGame } from "@/lib/bracket/gamesToWatch";

export const watchSubjectKey = (subject: Pick<ImplicationSubject, "entrantId" | "bracketNumber">) => `${subject.entrantId}:${subject.bracketNumber}`;

function kickoffLabel(game: WatchGame) {
  if (game.status === "live") return "Live";
  if (game.status === "updating") return "Final · Updating brackets";
  if (!game.scheduledAt || !Number.isFinite(Date.parse(game.scheduledAt))) return "Scheduled";
  return new Date(game.scheduledAt).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function GamesToWatchPanel({ games, subjects, selected, onSelect, href, onOpen, message }: {
  games: WatchGame[];
  subjects: ImplicationSubject[];
  selected: ImplicationSubject | null;
  onSelect: (subject: ImplicationSubject) => void;
  href?: (gameId: string) => string;
  onOpen?: (gameId: string) => void;
  message?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const more = games.length - 3;
  return <section aria-label="Games to Watch" className="space-y-3">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <h2 className="text-xl font-black text-white">Games to Watch</h2>
      {subjects.length > 1 ? <label className="min-w-0 text-xs font-semibold text-slate-300">
        Recommendations for
        <select className="mt-1 block min-h-11 max-w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-sm text-slate-100"
          value={selected ? watchSubjectKey(selected) : ""} onChange={(event) => {
            const subject = subjects.find((row) => watchSubjectKey(row) === event.target.value);
            if (subject) { setShowAll(false); onSelect(subject); }
          }}>
          {!selected ? <option value="">Choose a bracket</option> : null}
          {subjects.map((subject) => <option key={watchSubjectKey(subject)} value={watchSubjectKey(subject)}>{subject.label}</option>)}
        </select>
      </label> : null}
    </div>
    {message ? <p role="status" className="text-sm text-slate-400">{message}</p> : null}
    {games.length ? <ul className="grid gap-3 md:grid-cols-3">
      {(showAll ? games : games.slice(0, 3)).map((game) => {
        const content = <>
          <span className={`text-xs font-bold ${game.status === "live" ? "text-emerald-300" : "text-sky-300"}`}>{kickoffLabel(game)}</span>
          <span className="text-sm font-bold text-slate-200">{game.participants.map((team) => `${team.seed ? `#${team.seed} ` : ""}${team.name}`).join(" vs. ")}</span>
          <span className="mt-1 font-black leading-snug text-white">{game.headline}</span>
          {game.explanation ? <span className="text-sm leading-snug text-slate-300">{game.explanation}</span> : null}
          <span className="mt-auto pt-1 text-xs font-semibold text-sky-300">View implications →</span>
        </>;
        const className = "flex h-full w-full min-w-0 flex-col items-start gap-1.5 rounded-xl border border-slate-700 bg-slate-900 p-3 text-left hover:border-sky-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400";
        return <li key={game.gameId} data-watch-game={game.gameId}>
          {href ? <Link className={className} href={href(game.gameId)}>{content}</Link>
            : <button type="button" className={className} onClick={() => onOpen?.(game.gameId)}>{content}</button>}
        </li>;
      })}
    </ul> : null}
    {more > 0 ? <button type="button" aria-expanded={showAll} className="min-h-11 text-sm font-bold text-sky-300" onClick={() => setShowAll(!showAll)}>
      {showAll ? "Show fewer games" : `Show ${more} more ${more === 1 ? "game" : "games"}`}
    </button> : null}
  </section>;
}
