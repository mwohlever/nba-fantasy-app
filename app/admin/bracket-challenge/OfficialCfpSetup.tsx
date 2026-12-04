"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import CfpFieldSetup from "@/app/bracket-challenge/[contestId]/CfpFieldSetup";
import { bracketDeadlineFromLocalInput, bracketDeadlineToLocalInput } from "@/lib/bracket/deadlineInput";
import { bracketRoundLabel } from "@/lib/bracket/contestDefaults";

const endpoint = "/api/admin/bracket-challenge/official";
const launchGroups = [
  { name: "111", league: "48c15f73-7f52-416c-8153-21d82b38e3f4" },
  { name: "Test Group", league: "0d0688ee-7f06-4140-a47a-46b9280c6b2b" },
];
const inputClass = "w-full rounded border border-slate-600 bg-slate-900 px-2 py-1.5 text-white";
const buttonClass = "rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50";

type Game = { key: string; round: string; sources: string[]; kickoff: string | null; site: string; eventId: string | null };
type Setup = {
  competition: { id: number; status: string } | null;
  seeded?: number;
  games?: Game[];
  contests?: { id: string; league_id: string; status: string }[];
};

export default function OfficialCfpSetup() {
  const [data, setData] = useState<Setup | null>(null);
  const [games, setGames] = useState<Game[]>([]);
  const [seeded, setSeeded] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [fieldDirty, setFieldDirty] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal).catch((reason: unknown) => {
      if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load setup.");
    });
    return () => abort.abort();
  }, []);

  async function load(signal?: AbortSignal) {
    const response = await fetch(endpoint, { cache: "no-store", signal });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    setData(result);
    setGames(result.games ?? []);
    setSeeded(result.seeded ?? 0);
    setDirty(false);
  }

  async function act(action: string, schedule?: { game_key: string; kickoff: string | null; site: string; event_id: string | null }[]) {
    if (busy) return;
    if (action === "publish" && !window.confirm("Open official CFP submissions for both 111 and Test Group? Confirm the official field and schedule have been verified.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, schedule, confirmPublication: action === "publish" }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await load();
      setNotice(({ create: "Official tournament created in setup.", schedule: "Schedule saved.", bindings: "ESPN event bindings saved.", contests: "Both Group challenges are in setup.", publish: "Official submissions are open for both Groups." })[action] ?? "Saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save official CFP setup.");
    } finally {
      setBusy(false);
    }
  }

  function editGame(key: string, patch: Partial<Game>) {
    setGames((current) => current.map((game) => game.key === key ? { ...game, ...patch } : game));
    setDirty(true);
  }

  const setup = data?.competition?.status === "setup";
  const published = data?.competition?.status === "open" || data?.competition?.status === "in_progress";
  const schedulesSaved = data?.games?.length === 11 && data.games.every((game) => game.kickoff && game.site);
  const contestsReady = launchGroups.every((group) => data?.contests?.some((contest) => contest.league_id === group.league && contest.status === "setup"));

  function saveSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void act(setup ? "schedule" : "bindings", games.map((game) => ({
      game_key: game.key, kickoff: game.kickoff, site: game.site, event_id: game.eventId?.trim() || null,
    })));
  }

  return <section className="space-y-4 rounded-xl bg-slate-950 p-4 text-slate-100">
    <h2 className="text-lg font-bold">Official 2026–27 CFP</h2>
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
    {data && !data.competition && <button type="button" className={buttonClass} disabled={busy} onClick={() => void act("create")}>Create official tournament in setup</button>}
    {data?.competition && <>
      <p className="text-sm">Status <strong className="capitalize">{data.competition.status.replaceAll("_", " ")}</strong> · {seeded} of 12 seeds saved</p>
      {setup && <CfpFieldSetup competitionId={data.competition.id} onSaved={setSeeded} onDirtyChange={setFieldDirty} />}
      <form className="space-y-3 border-t border-slate-700 pt-3" onSubmit={saveSchedule}>
        <h3 className="font-semibold">Kickoffs, bowls, and ESPN events</h3>
        {setup && <p className="text-sm text-slate-300">Enter all kickoffs in your local time. Assign each bowl to its official bracket path.</p>}
        <div className="divide-y divide-slate-700">
          {games.map((game) => <div className="grid gap-2 py-2 sm:grid-cols-2" key={game.key}>
            <div className="text-sm sm:col-span-2">
              <strong>{game.key} · {bracketRoundLabel(game.round)}</strong> · {game.sources.join(" vs. ")}
            </div>
            <label className="text-xs">Kickoff
              <input className={inputClass} type="datetime-local" required={setup} disabled={!setup || busy} value={bracketDeadlineToLocalInput(game.kickoff)}
                onChange={(event) => editGame(game.key, { kickoff: bracketDeadlineFromLocalInput(event.target.value) })} />
            </label>
            <label className="text-xs">Host or bowl
              <input className={inputClass} required={setup} maxLength={120} disabled={!setup || busy} value={game.site}
                onChange={(event) => editGame(game.key, { site: event.target.value })} />
            </label>
            <label className="text-xs">ESPN event ID (optional)
              <input className={inputClass} type="text" inputMode="numeric" pattern="[0-9]*" disabled={busy || (!setup && (!published || Boolean(data.games?.find((saved) => saved.key === game.key)?.eventId)))}
                value={game.eventId ?? ""} onChange={(event) => editGame(game.key, { eventId: event.target.value })} />
            </label>
          </div>)}
        </div>
        {(setup || published) && <button className={buttonClass} disabled={busy || !dirty}>{setup ? "Save schedule" : "Save new ESPN bindings"}</button>}
      </form>
      <div className="space-y-2 border-t border-slate-700 pt-3">
        <h3 className="font-semibold">Group challenges</h3>
        <p className="text-sm text-slate-300">10 / 20 / 40 / 80 points, two brackets, managed entrants allowed, and deadline December 18 at 8 p.m. ET.</p>
        {launchGroups.map((group) => {
          const contest = data.contests?.find((item) => item.league_id === group.league);
          return <p className="text-sm" key={group.league}>{group.name} · {contest ? contest.status : "Setting up"}{contest && <> · <Link className="underline" href={"/bracket-challenge/" + contest.id + "/admin"}>Settings in this Group</Link></>}</p>;
        })}
        {setup && !contestsReady && <button type="button" className={buttonClass} disabled={busy || dirty} onClick={() => void act("contests")}>Create challenges for 111 and Test Group</button>}
        {setup && <button type="button" className={buttonClass} disabled={busy || dirty || fieldDirty || seeded !== 12 || !schedulesSaved || !contestsReady} onClick={() => void act("publish")}>Open official submissions for both Groups</button>}
      </div>
    </>}
  </section>;
}
