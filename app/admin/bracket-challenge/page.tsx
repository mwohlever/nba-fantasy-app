"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import OfficialCfpSetup from "./OfficialCfpSetup";
import AppNav from "@/components/AppNav";
import { bracketRoundLabel, cfpRoundPoints } from "@/lib/bracket/contestDefaults";
import { bracketDeadlineFromLocalInput } from "@/lib/bracket/deadlineInput";

type Tournament = { id: number; name: string; format: string; rounds: string[]; firstGame: number | null };
type AdminData = {
  groupName: string;
  leagueId: string;
  canCreateTest: boolean;
  tournaments: Tournament[];
  contests: { id: string; name: string; status: string; deadline: string | null }[];
};
const inputClass = "mt-1 block w-full rounded-lg border border-slate-400 px-3 py-2 text-slate-950";

export default function BracketCommissionerPage() {
  const router = useRouter();
  const [data, setData] = useState<AdminData | null>(null);
  const [choice, setChoice] = useState("");
  const [roundPoints, setRoundPoints] = useState<Record<string, number>>({});
  const [testName, setTestName] = useState("");
  const [deadline, setDeadline] = useState("");
  const [maxBrackets, setMaxBrackets] = useState(2);
  const [managed, setManaged] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/admin/bracket-challenge", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error);
        setData(payload);
      }).catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load Bracket Challenges.");
      });
    return () => controller.abort();
  }, []);

  function selectTournament(value: string) {
    setChoice(value);
    setError("");
    const tournament = data?.tournaments.find((item) => String(item.id) === value);
    const rounds = value === "test" ? Object.keys(cfpRoundPoints) : tournament?.rounds ?? [];
    setRoundPoints(Object.fromEntries(rounds.map((key) => [
      key, value === "test" || tournament?.format === "cfp" ? cfpRoundPoints[key] ?? 0 : 0,
    ])));
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !choice || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/admin/bracket-challenge", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leagueId: data.leagueId, mode: choice === "test" ? "test" : "shared",
          competitionId: choice === "test" ? null : Number(choice),
          testName, deadline: bracketDeadlineFromLocalInput(deadline), maxBrackets, managed, roundPoints,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      router.push("/bracket-challenge/" + encodeURIComponent(payload.contestId) + "/admin");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create the Bracket Challenge.");
      setSaving(false);
    }
  }

  const firstGame = data?.tournaments.find((tournament) => String(tournament.id) === choice)?.firstGame;

  return (
    <main className="bracket-settings-page min-h-screen bg-slate-50 px-4 py-5 text-slate-900">
      <div className="mx-auto max-w-3xl space-y-6">
        <AppNav />
        <header>
          <h1 className="text-2xl font-bold">Bracket Challenge commissioner settings</h1>
          {data && <p className="text-sm text-slate-600">{data.groupName}</p>}
          <Link className="text-sm font-semibold text-sky-800" href="/bracket-challenge">Bracket Challenge home</Link>
        </header>
        {error && <p role="alert" className="text-sm font-semibold text-red-700">{error}</p>}
        {!data && !error && <p role="status">Loading Bracket Challenges…</p>}
        {data && <>
          {data.canCreateTest && <OfficialCfpSetup />}
          <section>
            <h2 className="text-lg font-bold">Existing challenges</h2>
            {data.contests.length ? <ul className="divide-y divide-slate-200">
              {data.contests.map((contest) => <li key={contest.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>{contest.name} <span className="text-sm capitalize text-slate-600">· {contest.status.replaceAll("_", " ")}</span></span>
                <span className="flex gap-4 text-sm font-semibold text-sky-800">
                  <Link href={"/bracket-challenge/" + contest.id}>View challenge</Link>
                  <Link href={"/bracket-challenge/" + contest.id + "/admin"}>Contest settings</Link>
                </span>
              </li>)}
            </ul> : <p className="text-sm text-slate-600">This Group has no challenges yet.</p>}
          </section>
          <form onSubmit={(event) => void create(event)} className="space-y-4 border-t border-slate-200 pt-4">
            <h2 className="text-lg font-bold">Create Bracket Challenge</h2>
            {!data.tournaments.length && <p className="text-sm text-slate-600">No shared tournaments are available to add.</p>}
            {(data.tournaments.length > 0 || data.canCreateTest) && <>
              <label className="block text-sm font-semibold">Tournament
                <select required className={inputClass} value={choice} onChange={(event) => selectTournament(event.target.value)}>
                  <option value="">Select a tournament</option>
                  {data.tournaments.map((tournament) => <option key={tournament.id} value={tournament.id}>{tournament.name}</option>)}
                  {data.canCreateTest && <option value="test">Create an isolated CFP test</option>}
                </select>
              </label>
              {choice && <>
                {choice === "test" && <label className="block text-sm font-semibold">Test name
                  <input required maxLength={80} className={inputClass} value={testName} onChange={(event) => setTestName(event.target.value)} />
                </label>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm font-semibold">Contest deadline (local time)
                    <input required type="datetime-local" className={inputClass} value={deadline} onChange={(event) => setDeadline(event.target.value)} />
                    {firstGame != null && <span className="mt-1 block text-xs font-normal text-slate-600">First game {new Date(firstGame).toLocaleString()}</span>}
                  </label>
                  <label className="text-sm font-semibold">Brackets per entrant
                    <input required type="number" min={1} max={100} step={1} className={inputClass} value={maxBrackets} onChange={(event) => setMaxBrackets(Number(event.target.value))} />
                  </label>
                </div>
                <label className="flex items-center gap-2 text-sm font-semibold">
                  <input type="checkbox" checked={managed} onChange={(event) => setManaged(event.target.checked)} /> Allow managed entrants
                </label>
                <fieldset className="grid gap-3 sm:grid-cols-2">
                  <legend className="mb-2 font-semibold">Points per correct pick</legend>
                  {Object.entries(roundPoints).map(([round, points]) => <label className="text-sm font-semibold" key={round}>
                    {bracketRoundLabel(round)}
                    <input required type="number" min={0} step={1} className={inputClass} value={points}
                      onChange={(event) => setRoundPoints((current) => ({ ...current, [round]: Number(event.target.value) }))} />
                  </label>)}
                </fieldset>
                <p className="text-sm text-slate-600">{choice === "test" ? "Set the 12 test seeds in contest settings before opening." : "Review the settings and open the contest when you are ready."}</p>
                <button disabled={saving} className="rounded-lg bg-sky-800 px-4 py-2 font-semibold text-white disabled:opacity-60">
                  {saving ? "Creating…" : "Create Bracket Challenge"}
                </button>
              </>}
            </>}
          </form>
        </>}
      </div>
    </main>
  );
}
