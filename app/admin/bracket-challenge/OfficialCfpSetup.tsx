"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import CfpFieldSetup, { type CfpFieldSetupHandle } from "@/app/bracket-challenge/[contestId]/CfpFieldSetup";
import { bracketDeadlineFromLocalInput, bracketDeadlineToLocalInput } from "@/lib/bracket/deadlineInput";
import type { ImportEvent, TournamentImport } from "@/lib/bracket/tournamentImport";
import type { EventDiscovery } from "@/lib/bracket/eventDiscovery";
import { bracketRoundLabel } from "@/lib/bracket/contestDefaults";

const endpoint = "/api/admin/bracket-challenge/official";
const launchGroups = [
  { name: "111", league: "48c15f73-7f52-416c-8153-21d82b38e3f4" },
  { name: "Test Group", league: "0d0688ee-7f06-4140-a47a-46b9280c6b2b" },
];
const inputClass = "w-full rounded border border-slate-600 bg-slate-900 px-2 py-1.5 text-white";
const buttonClass = "rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50";

type SavedResult = {
  winner: string; updatedAt: string; updating: boolean;
  teams: { id: string; name: string }[]; homeTeamId: string; homeScore: number | null; awayScore: number | null;
};
type Game = {
  key: string; round: string; sources: string[]; kickoff: string | null; site: string; eventId: string | null;
  bindingEditable?: boolean;
  startedOrRecorded?: boolean;
  binding?: { status: string; kickoffMismatch: boolean; kickoff?: string; matchup?: string } | null;
  result?: SavedResult | null;
};

type ScheduleChange = {
  game_key: string; kickoff: string | null; site: string; event_id: string | null; expected_event_id: string | null;
};

const discoveryLabels = {
  confident: "Confident match",
  review: "Possible matches · review needed",
  unavailable: "No matching ESPN event available",
};

const bindingLabels: Record<string, string> = {
  valid: "Teams match", unmapped: "No event ID saved", provider_unavailable: "ESPN is unavailable",
  not_found: "Event not found on ESPN", duplicate: "ESPN returned more than one match for this ID",
  identity_mismatch: "Teams do not match", bound_unresolved: "Event found · waiting for both teams",
  partially_valid: "Known team matches · waiting for the other team",
};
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
  const [discovery, setDiscovery] = useState<EventDiscovery | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [importPreview, setImportPreview] = useState<TournamentImport | null>(null);
  const fieldEditor = useRef<CfpFieldSetupHandle>(null);
  const [importChoices, setImportChoices] = useState<Record<string, string>>({});
  const [correction, setCorrection] = useState<{ key: string; updatedAt: string; homeTeamId: string; homeScore: string; awayScore: string } | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal).catch((reason: unknown) => {
      if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load setup.");
    });
    return () => abort.abort();
  }, []);

  async function load(signal?: AbortSignal, verify = false) {
    const response = await fetch(verify ? `${endpoint}?verifyBindings=1` : endpoint, { cache: "no-store", signal });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    setData(result);
    setGames(result.games ?? []);
    setSeeded(result.seeded ?? 0);
    setDirty(false);
    setDiscovery(null);
    setChoices({});
  }

  async function act(action: string, schedule?: ScheduleChange[]) {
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

  async function findEspnGames() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${endpoint}?discoverBindings=1`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setDiscovery(result);
      setChoices({});
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to find ESPN games.");
    } finally {
      setBusy(false);
    }
  }

  async function previewOfficialBracket() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${endpoint}?importBracket=1`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setImportPreview(result);
      setImportChoices({});
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to preview the official CFP bracket.");
    } finally {
      setBusy(false);
    }
  }

  function applyImport() {
    if (!importPreview) return;
    const pending = new Map<string, ImportEvent>();
    const issues: string[] = [];
    for (const game of games) {
      const row = importPreview.games.find(({ key }) => key === game.key);
      const choice = importChoices[game.key];
      const candidate = choice !== undefined ? row?.candidates.find(({ id }) => id === choice) : row?.suggested;
      if (!candidate) continue;
      if ((game.eventId && game.eventId !== candidate.id) ||
          (game.site && candidate.site && game.site.trim().toLowerCase() !== candidate.site.toLowerCase()) ||
          (game.kickoff && candidate.kickoff && Date.parse(game.kickoff) !== Date.parse(candidate.kickoff))) {
        issues.push(`${game.key} conflicts with an existing value. Review it in the schedule editor.`);
      } else {
        pending.set(game.key, candidate);
      }
    }
    for (const [key, candidate] of pending) {
      if (games.some((game) => game.key !== key && game.eventId === candidate.id) ||
          [...pending].some(([other, event]) => other !== key && event.id === candidate.id)) {
        setError("Each ESPN event can only be assigned to one bracket path. Review the import selections.");
        return;
      }
    }
    const conflictingSeeds = fieldEditor.current?.applyImportedTeams(importPreview.teams);
    if (!conflictingSeeds) {
      setError("Wait for the field editor to finish loading, then apply the preview.");
      return;
    }
    if (conflictingSeeds.length) {
      issues.push(`Existing teams at seeds ${conflictingSeeds.join(", ")} differ from ESPN. Review the field and game paths manually.`);
      for (const key of pending.keys()) {
        if (games.find((game) => game.key === key)?.round !== "championship") pending.delete(key);
      }
    }
    if (pending.size) {
      setGames((current) => current.map((game) => {
        const candidate = pending.get(game.key);
        return candidate ? { ...game, eventId: game.eventId || candidate.id, site: game.site || candidate.site,
          kickoff: game.kickoff || candidate.kickoff } : game;
      }));
      setDirty(true);
      setDiscovery(null);
      setChoices({});
    }
    setError(issues.join(" "));
    setNotice("Import copied into the editable form. Review the field and schedule, then save each.");
  }

  async function verifyBindings() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await load(undefined, true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to check the saved ESPN bindings.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCorrection(event: FormEvent<HTMLFormElement>, game: Game, saved: SavedResult) {
    event.preventDefault();
    if (!correction || correction.key !== game.key || busy || !correction.homeScore || !correction.awayScore) return;
    const homeScore = Number(correction.homeScore), awayScore = Number(correction.awayScore);
    const home = saved.teams.find((team) => team.id === correction.homeTeamId);
    const away = saved.teams.find((team) => team.id !== correction.homeTeamId);
    if (!home || !away || homeScore === awayScore) {
      setError("Enter a final score with a winning team.");
      return;
    }
    const winnerChanged = (homeScore > awayScore ? home.id : away.id) !== saved.winner;
    const finalScore = `${home.name} ${homeScore}, ${away.name} ${awayScore}`;
    const message = winnerChanged ? `Save verified final ${finalScore} and reverse the recorded winner for both Groups?`
      : `Save verified final ${finalScore} for both Groups?`;
    if (!window.confirm(message)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "correctResult", gameKey: game.key, updatedAt: correction.updatedAt,
          homeTeamId: home.id, homeScore, awayScore, confirmCorrection: true, confirmWinnerChange: winnerChanged }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setCorrection(null);
      setNotice(result.scoringPending ? "Correction saved. Bracket scoring is queued for the next result sync." : "Correction saved and bracket scores updated.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save the result correction.");
    } finally {
      setBusy(false);
    }
  }

  function editGame(key: string, patch: Partial<Game>) {
    setGames((current) => current.map((game) => game.key === key ? { ...game, ...patch } : game));
    setDirty(true);
    setChoices((current) => ({ ...current, [key]: "" }));
    if ("kickoff" in patch || "site" in patch) {
      setDiscovery(null);
      setChoices({});
    }
  }

  const setup = data?.competition?.status === "setup";
  const published = data?.competition?.status === "open" || data?.competition?.status === "in_progress";
  const schedulesSaved = data?.games?.length === 11 && data.games.every((game) => game.kickoff && game.site);
  const contestsReady = launchGroups.every((group) => data?.contests?.some((contest) => contest.league_id === group.league && contest.status === "setup"));

  const savedGames = new Map(data?.games?.map((game) => [game.key, game]));
  const scheduleChanged = games.some((game) => {
    const saved = savedGames.get(game.key);
    return saved?.kickoff !== game.kickoff || saved?.site !== game.site;
  });
  const editable = (game: Game) => {
    const saved = savedGames.get(game.key);
    return setup || (published && !saved?.startedOrRecorded && (!saved?.eventId || saved.bindingEditable));
  };
  const availableFor = (key: string, eventId: string) => !games.some((game) =>
    game.key !== key && (game.eventId === eventId || savedGames.get(game.key)?.eventId === eventId || choices[game.key] === eventId));

  function applyChoices() {
    const selected = games.filter((game) => choices[game.key]);
    if (!selected.length) return;
    if (selected.some((game) => !editable(game) || !availableFor(game.key, choices[game.key]))) {
      setError("Each ESPN event can only be used once. Review the selections before applying them.");
      return;
    }
    setGames((current) => current.map((game) => choices[game.key] ? { ...game, eventId: choices[game.key] } : game));
    setChoices({});
    setDirty(true);
    setError("");
    setNotice("ESPN selections added to the form. Save to confirm the bindings.");
  }

  function saveSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const schedule = games.map((game) => ({
      game_key: game.key, kickoff: game.kickoff, site: game.site, event_id: game.eventId?.trim() || null,
      expected_event_id: savedGames.get(game.key)?.eventId ?? null,
    }));
    const ids = schedule.flatMap((game) => game.event_id ? [game.event_id] : []);
    if (new Set(ids).size !== ids.length) {
      setError("Each ESPN event can only be bound to one game.");
      return;
    }
    const changed = schedule.filter((game) => game.event_id !== game.expected_event_id);
    if (!setup && !changed.length) return;
    if (published && changed.some((game) => !game.event_id)) {
      setError("Enter a replacement ESPN event ID to correct a saved binding.");
      return;
    }
    const replacements = changed.filter((game) => game.expected_event_id);
    if (replacements.length && !window.confirm(`Change the saved ESPN bindings for ${replacements.map((game) => game.game_key).join(", ")}?`)) return;
    void act(setup ? "schedule" : "bindings", setup ? schedule : changed);
  }

  return <section className="space-y-4 rounded-xl bg-slate-950 p-4 text-slate-100">
    <h2 className="text-lg font-bold">Official 2026–27 CFP</h2>
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
    {data && !data.competition && <button type="button" className={buttonClass} disabled={busy} onClick={() => void act("create")}>Create official tournament in setup</button>}
    {data?.competition && <>
      <p className="text-sm">Status <strong className="capitalize">{data.competition.status.replaceAll("_", " ")}</strong> · {seeded} of 12 seeds saved</p>
      {setup && <section aria-label="Import official CFP bracket" className="space-y-2 border-t border-slate-700 pt-3">
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void previewOfficialBracket()}>
          {importPreview ? "Refresh official CFP bracket preview" : "Import Official CFP Bracket"}
        </button>
        {importPreview && <>
          <p className="text-sm text-slate-300">Review ESPN’s data and select games for any unresolved paths. Applying the preview fills blank fields. Use the field and schedule editors to change existing values.</p>
          {importPreview.issues.map((issue) => <p key={issue} className="text-sm text-amber-300">{issue}</p>)}
          <ol className="grid gap-x-4 text-sm sm:grid-cols-2">
            {importPreview.teams.map((team) => <li key={team.seed}>Seed {team.seed} · {team.displayName}</li>)}
          </ol>
          {importPreview.games.map((game) => {
            const row = games.find(({ key }) => key === game.key);
            const value = importChoices[game.key] ?? game.suggested?.id ?? "";
            const selected = game.candidates.find(({ id }) => id === value);
            return <div key={game.key} className="grid gap-1 border-t border-slate-800 pt-2 text-xs">
              <label>
                <strong>{game.key} · {row?.sources.join(" vs. ")}</strong>
                <select className={inputClass} value={value} disabled={busy || !game.candidates.length}
                  onChange={(event) => setImportChoices((current) => ({ ...current, [game.key]: event.target.value }))}>
                  <option value="">Leave for manual setup</option>
                  {game.candidates.map((event) => <option key={event.id} value={event.id}>{event.label} · {event.kickoff ? new Date(event.kickoff).toLocaleString() : "Time TBD"} · ESPN {event.id}</option>)}
                </select>
              </label>
              {selected && <p className="text-slate-300">{selected.kickoff ? new Date(selected.kickoff).toLocaleString() : "Kickoff time unconfirmed"}{selected.site && ` · ${selected.site}`}</p>}
              {game.issue && !game.suggested && <p className="text-amber-300">{game.issue}</p>}
            </div>;
          })}
          <button type="button" className={buttonClass} disabled={busy} onClick={applyImport}>Apply preview to form</button>
        </>}
      </section>}
      {setup && <CfpFieldSetup competitionId={data.competition.id} onSaved={setSeeded} onDirtyChange={setFieldDirty} ref={fieldEditor} />}
      <form className="space-y-3 border-t border-slate-700 pt-3" onSubmit={saveSchedule}>
        <h3 className="font-semibold">Kickoffs, bowls, and ESPN events</h3>
        {setup && <p className="text-sm text-slate-300">Enter all kickoffs in your local time. Assign each bowl to its official bracket path.</p>}
        {(setup || published) && <div className="space-y-1">
          <button type="button" className={buttonClass}
            disabled={busy || fieldDirty || scheduleChanged || !games.some((game) => game.kickoff)}
            onClick={() => void findEspnGames()}>Find ESPN Games</button>
          <p className="text-xs text-slate-300">Save the field and kickoffs before searching. Review ESPN matches below or enter an event ID manually. Bindings are optional for publication.</p>
          {discovery && !discovery.events.length && <p role="status" className="text-sm text-slate-300">ESPN has no events available for the saved dates.</p>}
        </div>}
        <div className="divide-y divide-slate-700">
          {games.map((game) => {
            const match = discovery?.matches[game.key];
            const candidates = (match?.candidates ?? []).filter(({ eventId }) => availableFor(game.key, eventId));
            const candidateIds = new Set(candidates.map(({ eventId }) => eventId));
            const otherEvents = discovery?.events.filter((event) => !candidateIds.has(event.id) && availableFor(game.key, event.id));
            const eventLabel = (id: string) => {
              const event = discovery?.events.find((event) => event.id === id);
              return event ? `${event.title} · ${new Date(event.kickoff).toLocaleString()} · ESPN ${id}` : id;
            };
            return <div className="grid gap-2 py-2 sm:grid-cols-2" key={game.key}>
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
              <input className={inputClass} type="text" inputMode="numeric" pattern="[1-9][0-9]*" disabled={busy || !editable(game)}
                value={game.eventId ?? ""} onChange={(event) => editGame(game.key, { eventId: event.target.value })} />
            </label>
            {discovery && match && editable(game) && <div className="space-y-1 text-xs sm:col-span-2">
              <p className="font-semibold">{discoveryLabels[candidates.length
                ? candidates[0].eventId === match.candidates[0]?.eventId ? match.status : "review"
                : "unavailable"]}</p>
              {candidates[0] && <p>{eventLabel(candidates[0].eventId)} · {candidates[0].evidence.join(" · ")}</p>}
              {(candidates.length > 0 || Boolean(otherEvents?.length)) && <label className="block">
                ESPN event for {game.key}
                <select className={inputClass} disabled={busy} value={choices[game.key] ?? ""}
                  onChange={(event) => setChoices((current) => ({ ...current, [game.key]: event.target.value }))}>
                  <option value="">Keep current entry</option>
                  {candidates.length > 0 && <optgroup label="Suggested events">
                    {candidates.map(({ eventId }) => <option key={eventId} value={eventId}>{eventLabel(eventId)}</option>)}
                  </optgroup>}
                  {Boolean(otherEvents?.length) && <optgroup label="Other ESPN events · manual selection">
                    {otherEvents?.map(({ id }) => <option key={id} value={id}>{eventLabel(id)}</option>)}
                  </optgroup>}
                </select>
              </label>}
            </div>}
            {game.binding && <p className="text-xs text-slate-300 sm:col-span-2">
              {bindingLabels[game.binding.status] ?? game.binding.status}
              {game.binding.matchup && <> · ESPN lists {game.binding.matchup}</>}
              {game.binding.kickoffMismatch && <> · Kickoff differs from ESPN ({bracketDeadlineToLocalInput(game.binding.kickoff ?? null).replace("T", " ")} local)</>}
            </p>}
          </div>;
          })}
        </div>
        {discovery && Object.values(choices).some(Boolean) && <button type="button" className={buttonClass}
          disabled={busy} onClick={applyChoices}>Apply selected ESPN events</button>}
        {(setup || published) && <button className={buttonClass} disabled={busy || !dirty || Object.values(choices).some(Boolean)}>{setup ? "Save schedule" : "Save ESPN bindings"}</button>}
      </form>
      <button type="button" className={buttonClass} disabled={busy || dirty || fieldDirty}
        onClick={() => void verifyBindings()}>Check saved ESPN bindings</button>
      {games.some((game) => game.result) && <section aria-label="Official result corrections" className="space-y-2 border-t border-slate-700 pt-3">
        <h3 className="font-semibold">Official result corrections</h3>
        <p className="text-sm text-slate-300">Verify the final score against the official record before correcting it. Changes apply to both Groups.</p>
        {games.map((game) => {
          const saved = game.result;
          if (!saved) return null;
          const editing = correction?.key === game.key ? correction : null;
          return <div key={game.key} className="space-y-2 rounded border border-slate-700 p-2">
            <p className="text-sm">
              <strong>{game.key}</strong> · {saved.homeScore !== null && saved.awayScore !== null
                ? saved.teams.map((team) => `${team.name} ${team.id === saved.homeTeamId ? saved.homeScore : saved.awayScore}`).join(" – ")
                : `${saved.teams.map((team) => team.name).join(" vs. ")} · Score missing`}
              {saved.updating ? " · Updating brackets" : ""}
            </p>
            {editing ? <form className="grid gap-2 sm:grid-cols-3" onSubmit={(event) => void saveCorrection(event, game, saved)}>
              <label className="text-xs">Home team
                <select className={inputClass} value={editing.homeTeamId} disabled={busy} onChange={(event) =>
                  setCorrection({ ...editing, homeTeamId: event.target.value, homeScore: "", awayScore: "" })}>
                  {saved.teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
                </select>
              </label>
              <label className="text-xs">Home final score
                <input className={inputClass} type="number" min="0" max="999" required disabled={busy} value={editing.homeScore}
                  onChange={(event) => setCorrection({ ...editing, homeScore: event.target.value })} />
              </label>
              <label className="text-xs">Away final score · {saved.teams.find((team) => team.id !== editing.homeTeamId)?.name}
                <input className={inputClass} type="number" min="0" max="999" required disabled={busy} value={editing.awayScore}
                  onChange={(event) => setCorrection({ ...editing, awayScore: event.target.value })} />
              </label>
              <div className="flex gap-2">
                <button className={buttonClass} disabled={busy}>Review and save correction</button>
                <button type="button" className="text-sm underline" disabled={busy} onClick={() => setCorrection(null)}>Cancel</button>
              </div>
            </form> : <button type="button" className={buttonClass} disabled={busy || dirty || fieldDirty} onClick={() =>
              setCorrection({ key: game.key, updatedAt: saved.updatedAt, homeTeamId: saved.homeTeamId, homeScore: saved.homeScore?.toString() ?? "", awayScore: saved.awayScore?.toString() ?? "" })}>
              Correct final
            </button>}
          </div>;
        })}
      </section>}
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
