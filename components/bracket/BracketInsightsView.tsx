"use client";

import Link from "next/link";
import type { ImplicationSubject } from "@/lib/bracket/gameImplications.server";
import type { InsightsPerspective, InsightsResponse } from "@/lib/bracket/insightsOverview";
import { bracketRoundLabel } from "@/lib/bracket/contestDefaults";
import { pointLabel, possiblePoints } from "@/lib/bracket/implicationCopy";

export const insightSubjectKey = (subject: ImplicationSubject) =>
  subject.entryId !== null && subject.snapshotStatus !== "draft" ? `entry:${subject.entryId}` : `bracket:${subject.entrantId}:${subject.bracketNumber}`;

const panel = "rounded-2xl border border-slate-700 bg-slate-900 p-4";
const muted = "text-sm text-slate-300";

function GameLink({ gameId, href, onGame, children }: {
  gameId: string; href?: (gameId: string) => string; onGame?: (gameId: string) => void; children: React.ReactNode;
}) {
  const className = "inline-flex min-h-11 items-center text-sm font-semibold text-blue-300 hover:text-blue-100";
  if (onGame) return <button type="button" onClick={() => onGame(gameId)} className={className}>{children}</button>;
  if (href) return <Link href={href(gameId)} className={className}>{children}</Link>;
  return <span>{children}</span>;
}

export default function BracketInsightsView({ perspective, onPerspective, data, busy, error, onRetry, onSelect, href, onGame }: {
  perspective: InsightsPerspective;
  onPerspective: (view: InsightsPerspective) => void;
  data: InsightsResponse | null;
  busy?: boolean;
  error?: string;
  onRetry?: () => void;
  onSelect: (subject: ImplicationSubject) => void;
  href?: (gameId: string) => string;
  onGame?: (gameId: string) => void;
}) {
  const participant = data?.participant;
  const competition = data?.competition;
  const sections = [
    { label: "Your brackets", rows: data?.subjects.filter((subject) => subject.isAccountOwner) ?? [] },
    { label: "Managed brackets", rows: data?.subjects.filter((subject) => !subject.isAccountOwner && subject.isManagedByViewer) ?? [] },
    { label: "Group brackets", rows: data?.subjects.filter((subject) => !subject.isAccountOwner && !subject.isManagedByViewer) ?? [] },
  ];
  return <section aria-label="Bracket Insights" className="space-y-4">
    <div className="flex flex-wrap gap-2" role="group" aria-label="Insights perspective">
      {(["participant", "competition"] as const).map((view) => <button type="button" key={view}
        aria-pressed={perspective === view} onClick={() => onPerspective(view)}
        className={`min-h-11 rounded-full border px-4 text-sm font-bold ${perspective === view ? "border-sky-400 bg-sky-500/20 text-sky-100" : "border-slate-700 bg-slate-900 text-slate-300"}`}>
        {view === "participant" ? "By Participant" : "Competition"}
      </button>)}
    </div>
    {busy ? <p role="status" className={muted}>Loading insights…</p> : null}
    {error ? <p role="alert" className="text-sm text-rose-300">{error} {onRetry && <button type="button" className="underline" onClick={onRetry}>Retry</button>}</p> : null}
    {data && perspective === "participant" && <>
      {data.subjects.length > 0 && <label className="block max-w-md text-sm font-semibold">Viewing bracket
        <select className="mt-1 block min-h-11 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 text-slate-100"
          value={data.subject ? insightSubjectKey(data.subject) : ""} onChange={(event) => {
            const subject = data.subjects.find((row) => insightSubjectKey(row) === event.target.value);
            if (subject) onSelect(subject);
          }}>
          {!data.subject && <option value="">Choose a bracket</option>}
          {sections.filter(({ rows }) => rows.length).map(({ label, rows }) => <optgroup key={label} label={label}>
            {rows.map((row) => <option key={insightSubjectKey(row)} value={insightSubjectKey(row)}>{row.label}</option>)}
          </optgroup>)}
        </select>
      </label>}
      {data.readiness === "field_pending" ? <p className={muted}>Insights open once the tournament field is set.</p>
        : data.readiness === "snapshot_pending" ? <p className={muted}>This bracket’s locked picks are still being prepared.</p>
        : !participant && !busy ? <p className={muted}>{data.subjects.length ? "Choose a bracket to see its outlook." : "No brackets are available to view yet."}</p>
        : null}
      {participant && <>
        <div className={panel}>
          <h2 className="text-lg font-black">Bracket outlook</h2>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <div><dt className="text-slate-400">Champion pick</dt><dd className="font-bold">{participant.champion ?? "No pick yet"}</dd></div>
            <div><dt className="text-slate-400">Finalist picks</dt><dd className="font-bold">{participant.finalists.join(" and ") || "No picks yet"}</dd></div>
            <div><dt className="text-slate-400">Points earned</dt><dd className="font-bold tabular-nums">{participant.pointsEarned}</dd></div>
            <div><dt className="text-slate-400">Maximum possible now</dt><dd className="font-bold tabular-nums">{participant.maximumPossible}</dd></div>
            <div><dt className="text-slate-400">Points still available</dt><dd className="font-bold tabular-nums">{participant.remaining}</dd></div>
          </dl>
          {participant.outlook && <p className="mt-3 font-semibold text-sky-200">{participant.outlook}</p>}
        </div>
        <div className="space-y-2">
          <h2 className="text-lg font-black">Key Rooting Interests</h2>
          {!participant.guide.length && <p className={muted}>No key rooting interests stand out right now.</p>}
          {participant.guide.map((game) => <article key={game.gameId} className={panel}>
            <p className="text-xs font-bold text-sky-300">{bracketRoundLabel(game.round)} · {game.status === "in_progress" ? "Live" : game.status === "updating"
              ? "Awaiting official result" : game.scheduledAt ? new Date(game.scheduledAt).toLocaleString() : "Kickoff TBD"}</p>
            <h3 className="mt-1 font-bold">{game.teams.join(" vs. ")}</h3>
            <p className={muted}>Original pick: {game.original ?? "No pick"}{game.original && !game.originalInMatchup ? " (not in this matchup)" : ""}</p>
            {game.interests.map((interest) => <p key={interest.team} className={muted}>
              A loss by {interest.team} would cost this bracket {possiblePoints(interest.immediate, interest.downstream)}.
            </p>)}
            {!game.interests.length && game.preferred && <p className={muted}>This bracket has no points to earn here, but the result can change its standing.</p>}
            {game.groupNote && <p className={muted}>{game.groupNote}</p>}
            {game.preferred && <p className="mt-2 text-sm font-semibold text-emerald-200">Better for the standings: {game.preferred.team}. {game.preferred.reason}</p>}
            <GameLink gameId={game.gameId} href={href} onGame={onGame}>Game implications →</GameLink>
          </article>)}
        </div>
      </>}
    </>}
    {data && perspective === "competition" && <>
      {data.poolState === "pre_lock" ? <div className={panel}><h2 className="font-bold">Group coverage opens at lock</h2>
        <p className={muted}>Picks stay private while brackets are editable. Once the contest locks and the entries are ready, this view will cover what’s at stake across the Group.</p>
        {data.contestLock.effectiveLockAt && <p className="mt-2 text-sm font-semibold">Scheduled lock · {new Date(data.contestLock.effectiveLockAt).toLocaleString()}</p>}
      </div>
        : data.poolState === "freezing" ? <p className={muted}>The Group’s locked brackets are still being prepared. Competition stories will appear when all entries are ready.</p>
        : !competition?.total ? <p className={muted}>There are no Group entries to cover yet.</p> : <>
          {competition.final ? <div className={panel}><h2 className="text-lg font-black">{competition.final.awaitingScore ? "First on bracket points"
            : competition.final.leaders.length === 1 ? "Group winner" : "Shared first place"}</h2>
            <p className={muted}>{competition.final.leaders.join(", ")} · {pointLabel(competition.final.points)}{competition.final.awaitingScore ? " · Awaiting the official championship score" : ""}</p></div> : null}
          {competition.stories.length > 0 && <div className={panel}><h2 className="text-lg font-black">Around the Group</h2>
            <ul className="mt-2 divide-y divide-slate-700">{competition.stories.map((story) => <li key={story.key} className="py-3">
              <h3 className="font-semibold">{story.headline}</h3>
              {story.detail && <p className={muted}>{story.detail}</p>}
              {story.gameId && <GameLink gameId={story.gameId} href={href} onGame={onGame}>Game implications →</GameLink>}
            </li>)}</ul></div>}
          {!competition.final && (competition.hasResults || competition.clinched.length > 0 || competition.eliminated > 0 || competition.paths.length > 0 || competition.race?.some((row) => row.necessary.length)) && <div className={panel}><h2 className="text-lg font-black">The race for first</h2>
            {(competition.clinched.length > 0 || competition.eliminated > 0) && <p className={muted}>{competition.clinched.length ? `${competition.clinched.join(", ")} secured first place.`
              : competition.eliminated ? `${competition.contenders} still in contention · ${competition.eliminated} out of the race for first`
                : ""}</p>}
            {competition.race?.length > 0 && <ul className="mt-3 space-y-2 text-sm">{competition.race.map((row) => <li key={row.label}>
              <span className="font-semibold">{row.label}</span> · {row.outlook}
              {row.reason && <p className={muted}>{row.reason}</p>}
              {!row.eliminated && row.necessary.length > 0 && <p className={muted}>Needs {row.necessary.join(" and ")} to win to stay in contention.</p>}
            </li>)}</ul>}
            {competition.paths.length > 0 && <ul className="mt-2 space-y-2 text-sm text-slate-300">{competition.paths.map((path) => <li key={path.label}>
              One path to first on points for {path.label}: {path.winners.join(" → ")}.
            </li>)}</ul>}
          </div>}
          {competition.champions.length > 0 && <div className={panel}><h2 className="text-lg font-black">Championship picks</h2>
            {competition.championshipSummary && <p className={muted}>{competition.championshipSummary}</p>}
            <ul className="mt-2 space-y-1 text-sm text-slate-300">{competition.champions.map((row) => <li key={row.team}>{row.team} · {row.count} of {competition.total}{row.status ? ` · ${row.status}` : ""}</li>)}</ul>
          </div>}
        </>}
    </>}
  </section>;
}
