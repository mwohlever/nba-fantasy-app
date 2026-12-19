"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { ImplicationSubject } from "@/lib/bracket/gameImplications.server";
import type { WatchGame } from "@/lib/bracket/gamesToWatch";

export const watchSubjectKey = (subject: Pick<ImplicationSubject, "entrantId" | "bracketNumber">) => `${subject.entrantId}:${subject.bracketNumber}`;

function kickoffLabel(game: WatchGame) {
  if (game.status === "live") return "Live";
  if (game.status === "updating") return "Final · Updating brackets";
  if (!game.scheduledAt || !Number.isFinite(Date.parse(game.scheduledAt))) return "Scheduled";
  return new Date(game.scheduledAt).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function GamesToWatchPanel({ games, subjects, selected, onSelect, href, onOpen }: {
  games: WatchGame[];
  subjects: ImplicationSubject[];
  selected: ImplicationSubject | null;
  onSelect: (subject: ImplicationSubject) => void;
  href?: (gameId: string) => string;
  onOpen?: (gameId: string) => void;
}) {
  return <section aria-label="Games to Watch" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <h2 className="text-xl font-black text-white">Games to Watch</h2>
      {subjects.length > 1 ? <label className="min-w-0 text-xs font-semibold text-slate-300">
        Recommendations for
        <select className="mt-1 block min-h-11 max-w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-sm text-slate-100"
          value={selected ? watchSubjectKey(selected) : ""} onChange={(event) => {
            const subject = subjects.find((row) => watchSubjectKey(row) === event.target.value);
            if (subject) onSelect(subject);
          }}>
          {!selected ? <option value="">Choose a bracket</option> : null}
          {subjects.map((subject) => <option key={watchSubjectKey(subject)} value={watchSubjectKey(subject)}>{subject.label}</option>)}
        </select>
      </label> : null}
    </div>
    {games.length ? <WatchCards key={JSON.stringify([selected && watchSubjectKey(selected), games.slice(0, 3).map((game) => game.gameId)])}
      games={games.slice(0, 3)} href={href} onOpen={onOpen} /> : null}
  </section>;
}

function WatchCards({ games, href, onOpen }: {
  games: WatchGame[];
  href?: (gameId: string) => string;
  onOpen?: (gameId: string) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState(0);
  const multiple = games.length > 1;

  function updateActive() {
    const track = list.current;
    if (!track || !multiple) return;
    const first = track.firstElementChild as HTMLElement | null;
    if (!first) return;
    const closest = Array.from(track.children).reduce((best, item, index) => {
      const offset = (item as HTMLElement).offsetLeft - first.offsetLeft;
      const distance = Math.abs(offset - track.scrollLeft);
      return distance < best.distance ? { index, distance } : best;
    }, { index: 0, distance: Infinity });
    setActive(closest.index);
  }

  function goTo(index: number) {
    const track = list.current;
    const first = track?.firstElementChild as HTMLElement | null;
    const card = track?.children[index] as HTMLElement | undefined;
    if (track && first && card) track.scrollTo({ left: card.offsetLeft - first.offsetLeft });
  }

  return <>
    <ul ref={list} onScroll={multiple ? updateActive : undefined}
      className={multiple
        ? "relative flex min-w-0 max-w-full snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain pb-1 motion-safe:scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:grid md:grid-cols-3 md:snap-none md:overflow-visible md:pb-0"
        : "grid min-w-0 gap-3 md:grid-cols-3"}>
      {games.map((game) => {
        const content = <>
          <span className={`text-xs font-bold ${game.status === "live" ? "text-emerald-300" : "text-sky-300"}`}>{kickoffLabel(game)}</span>
          <span className="text-sm font-bold text-slate-200">{game.participants.map((team) => `${team.seed ? `#${team.seed} ` : ""}${team.name}`).join(" vs. ")}</span>
          <span className="mt-1 font-black leading-snug text-white">{game.headline}</span>
          {game.explanation ? <span className="text-sm leading-snug text-slate-300">{game.explanation}</span> : null}
          <span className="mt-auto pt-1 text-xs font-semibold text-sky-300">View implications →</span>
        </>;
        const className = "flex h-full w-full min-w-0 flex-col items-start gap-1.5 rounded-xl border border-slate-700 bg-slate-900 p-3 text-left break-words hover:border-sky-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400";
        return <li key={game.gameId} data-watch-game={game.gameId} className={multiple ? "min-w-0 shrink-0 basis-[calc(100%_-_2rem)] snap-start" : "min-w-0"}>
          {href ? <Link className={className} href={href(game.gameId)}>{content}</Link>
            : <button type="button" className={className} onClick={() => onOpen?.(game.gameId)}>{content}</button>}
        </li>;
      })}
    </ul>
    {multiple && <div role="group" aria-label="Games to Watch pagination" className="flex justify-center md:hidden">
      {games.map((game, index) => <button key={game.gameId} type="button" onClick={() => goTo(index)}
        aria-label={`Show game ${index + 1} of ${games.length}`} aria-current={active === index ? "true" : undefined}
        className="flex h-8 w-8 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
        <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full transition-colors ${active === index ? "bg-sky-300" : "bg-slate-600"}`} />
      </button>)}
    </div>}
  </>;
}
