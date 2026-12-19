"use client";

import Link from "next/link";
import {
  useEffect,
  useState,
  useRef,
} from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";

import AppNav from "@/components/AppNav";
import BracketMakePicks from "@/components/bracket/BracketMakePicks";
import BracketTopologyPreview from "@/components/bracket/BracketTopologyPreview";
import EditNameButton from "@/components/ui/EditNameButton";
import TextEntryDialog from "@/components/ui/TextEntryDialog";
import { canAddManagedBracketEntrant, canEditBracketGame } from "@/lib/bracket/lifecycle";
import { usesChampionshipTiebreaker } from "@/lib/bracket/ranking";
import { bracketDisplayLabel } from "@/lib/bracket/names";

type InsightResponse = {
  visibility: { personal: "available"; pool: "pre_lock" | "freezing" | "available" };
  identity: { championPick: string | null; selectedPicks: number; totalGames: number; alivePicks: number | null; bustedPicks: number | null };
  pool: { totalBrackets: number; champion: { teamId: string; count: number; denominator: number }[] } | null;
  teamNames: Record<string, string>;
};

type Game = {
  id: number;
  gameKey: string;
  roundKey: string;
  roundOrder: number;
  gameOrder: number;
  sourceATeamId: string | null;
  sourceAGameId: number | null;
  sourceASeed: number | null;
  sourceBTeamId: string | null;
  sourceBGameId: number | null;
  sourceBSeed: number | null;
  lockAt: string | null;
  status: string;
};

type ChallengeResponse = {
  success?: boolean;
  error?: string;
  group?: {
    id: string;
    name: string;
    slug: string;
  };
  contest?: {
    id: string;
    status: string;
    lockAt: string | null;
    maxBracketsPerEntrant: number;
    managedEntrantsAllowed: boolean;
    rulesVersion: number;
    rulesSnapshot: Record<
      string,
      unknown
    >;
  };
  competition?: {
    id: number;
    sportKey: string;
    formatKey: string;
    season: number;
    name: string;
    status: string;
    startsAt: string | null;
    endsAt: string | null;
    topologyVersion: number;
  };
  games?: Game[];
  teams?: {
    seed: number;
    providerTeamId: string;
    displayName: string;
    abbreviation: string | null;
    logoUrl: string | null;
  }[];
};

function statusLabel(
  status: string,
) {
  if (status === "open")
    return "Open";
  if (status === "locked")
    return "Locked";
  if (status === "in_progress")
    return "Live";
  if (status === "final")
    return "Final";
  return "Setup";
}

export default function BracketChallengeDetailPage() {
  const { contestId } = useParams<{ contestId: string }>();
  const searchParams = useSearchParams();
  const editorKey = JSON.stringify([contestId, searchParams.get("entryId"), searchParams.get("entrantId"), searchParams.get("bracket")]);
  return <BracketEditor key={editorKey} contestId={contestId} />;
}

function BracketEditor({ contestId }: { contestId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const entrantIdFromUrl =
    searchParams.get("entrantId") ?? "";
  const entryIdFromUrl = searchParams.get("entryId") ?? "";
  const bracketNumberFromUrl = (() => {
    const value = Number(
      searchParams.get("bracket") ?? "1",
    );
    return Number.isInteger(value) && value > 0
      ? value
      : 1;
  })();

  const [data, setData] =
    useState<ChallengeResponse | null>(
      null,
    );
  const [loading, setLoading] =
    useState(true);
  const [error, setError] =
    useState("");
  const [picks, setPicks] =
    useState<Record<string, string | null | undefined>>({});
  const [masterBracketId, setMasterBracketId] =
    useState<string | null>(null);
  const [loadedBracketNumber, setLoadedBracketNumber] =
    useState<number>(bracketNumberFromUrl);
  const [loadedEntrantName, setLoadedEntrantName] =
    useState<string | null>(null);
  const [bracketName, setBracketName] = useState<string | null>(null);
  const [bracketNames, setBracketNames] = useState<Record<number, string | null>>({});
  const [canRename, setCanRename] = useState(true);
  const [nameDialog, setNameDialog] = useState<"rename" | "entrant" | null>(null);
  const [insights, setInsights] = useState<InsightResponse | null>(null);
  const [entrants, setEntrants] = useState<{ id: string; kind: "account" | "managed"; displayName: string }[]>([]);
  const [selectedEntrantId, setSelectedEntrantId] =
    useState(entrantIdFromUrl);
  const bracketNumber = bracketNumberFromUrl;
  const [savingGameKey, setSavingGameKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState("");
  const saveInFlight = useRef(false);
  const [reload, setReload] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const [view, setView] =
    useState<"picks" | "bracket">(
      "picks",
    );
  const [tiebreakerValue, setTiebreakerValue] =
    useState("");
  const [entryFrozen, setEntryFrozen] = useState(false);
  const [frozenRules, setFrozenRules] = useState<Record<string, unknown> | null>(null);
  const [frozenSubjects, setFrozenSubjects] = useState<{ entryId: number; label: string }[]>([]);
  const [selectedEntryId, setSelectedEntryId] = useState<number | null>(null);
  const [savedSelection, setSavedSelection] = useState(false);
  const [savingTiebreaker, setSavingTiebreaker] =
    useState(false);
  const [printMode, setPrintMode] =
    useState<"filled" | "blank">("filled");

  useEffect(() => {
    const restorePrintMode = () => setPrintMode("filled");
    window.addEventListener("afterprint", restorePrintMode);
    return () => window.removeEventListener("afterprint", restorePrintMode);
  }, []);

  const deadline = data?.contest?.lockAt;
  useEffect(() => {
    if (!deadline || new Date(deadline).getTime() <= clock) return;
    const remaining = new Date(deadline).getTime() - Date.now();
    if (remaining <= 0) {
      const timer = window.setTimeout(() => { setClock(Date.now()); setReload((value) => value + 1); }, 0);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => { setClock(Date.now()); if (remaining <= 2_147_483_647) setReload((value) => value + 1); }, Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [deadline, clock]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        setLoading(true);
        setError("");

        const [
          response,
          masterResponse,
        ] = await Promise.all([
          fetch(
            `/api/bracket-challenge/contests/${encodeURIComponent(
              contestId,
            )}`,
            {
              cache: "no-store",
            },
          ),
          fetch(
            `/api/bracket-challenge/contests/${encodeURIComponent(
              contestId,
            )}/master-bracket?${new URLSearchParams({ ...(entryIdFromUrl ? { entryId: entryIdFromUrl } : {}), ...(entrantIdFromUrl ? { entrantId: entrantIdFromUrl } : {}), bracketNumber: String(bracketNumber) })}`,
            {
              cache: "no-store",
            },
          ),
        ]);

        const result =
          (await response.json()) as ChallengeResponse;

        const masterResult =
          (await masterResponse.json()) as {
            success?: boolean;
            error?: string;
            masterBracket?: {
              id: string;
              bracketNumber?: number;
              entrantName?: string | null;
              tiebreakerValue: number | null;
              picks: Record<
                string,
                string | null | undefined
              >;
              readOnly?: boolean;
              rulesSnapshot?: Record<string, unknown>;
              name?: string | null;
            };
            entrants?: { id: string; kind: "account" | "managed"; displayName: string }[];
            selectedEntrantId?: string;
            contestEntry?: { id?: number; lockedAt: string | null } | null;
            subjects?: { entryId: number; label: string }[];
            bracketNames?: Record<number, string | null>;
          };

        if (!response.ok) {
          throw new Error(
            result.error ??
              "Unable to load challenge.",
          );
        }

        if (masterResponse.status === 403 && entryIdFromUrl && !cancelled) {
          router.replace("/bracket-challenge/" + encodeURIComponent(contestId) + "/bracket", { scroll: false });
          return;
        }
        if (!masterResponse.ok) {
          throw new Error(
            masterResult.error ??
              "Unable to load your bracket.",
          );
        }

        if (!cancelled) {
          setData(result);
          setEntryFrozen(Boolean(masterResult.contestEntry?.lockedAt));
          setFrozenRules(masterResult.masterBracket?.rulesSnapshot ?? null);
          setFrozenSubjects(masterResult.subjects ?? []);
          setSelectedEntryId(masterResult.contestEntry?.id ?? null);
          setPicks(
            masterResult.masterBracket
              ?.picks ?? {},
          );
          setMasterBracketId(
            masterResult.masterBracket
              ?.id ?? null,
          );
          setLoadedBracketNumber(
            masterResult.masterBracket?.bracketNumber ?? bracketNumber,
          );
          setLoadedEntrantName(
            masterResult.masterBracket?.entrantName ?? null,
          );
          setBracketName(masterResult.masterBracket?.name ?? null);
          setBracketNames(masterResult.bracketNames ?? {});
          setCanRename(masterResult.masterBracket?.readOnly !== true);
          setEntrants(masterResult.entrants ?? []);
          setSelectedEntrantId(masterResult.selectedEntrantId ?? entrantIdFromUrl);
          setTiebreakerValue(
            masterResult.masterBracket
              ?.tiebreakerValue != null
              ? String(
                  masterResult.masterBracket
                    .tiebreakerValue,
                )
              : "",
          );
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(
            loadError instanceof
              Error
              ? loadError.message
              : "Unable to load challenge.",
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    if (contestId) {
      void load();
    }

    return () => {
      cancelled = true;
    };
  }, [contestId, entrantIdFromUrl, bracketNumber, entryIdFromUrl, reload, router]);

  useEffect(() => {
    if (!masterBracketId || !contestId) return;
    const params = new URLSearchParams(entryIdFromUrl
      ? { entryId: entryIdFromUrl }
      : { entrantId: selectedEntrantId, bracketNumber: String(bracketNumber) });
    let cancelled = false;
    void fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/insights?${params}`, { cache: "no-store" })
      .then(async (response) => response.ok ? await response.json() as InsightResponse : null)
      .then((result) => { if (!cancelled) setInsights(result); })
      .catch(() => { if (!cancelled) setInsights(null); });
    return () => { cancelled = true; };
  }, [contestId, entryIdFromUrl, selectedEntrantId, bracketNumber, masterBracketId, picks]);

  async function handleRename(proposed: string) {
    const response = await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/master-bracket`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rename", entrantId: selectedEntrantId, bracketNumber: loadedBracketNumber, name: proposed }),
    });
    const result = await response.json() as { name?: string | null; error?: string };
    if (!response.ok) throw new Error(result.error ?? "Unable to rename bracket.");
    setBracketName(result.name ?? null);
    setBracketNames((current) => ({ ...current, [loadedBracketNumber]: result.name ?? null }));
  }

  function selectBracket(
    entrantId: string,
    nextBracketNumber: number,
  ) {
    if (saveInFlight.current) return;

    const nextParams = new URLSearchParams(
      searchParams.toString(),
    );

    nextParams.delete("entryId");
    if (entrantId) {
      nextParams.set("entrantId", entrantId);
    } else {
      nextParams.delete("entrantId");
    }

    if (nextBracketNumber > 1) {
      nextParams.set(
        "bracket",
        String(nextBracketNumber),
      );
    } else {
      nextParams.delete("bracket");
    }

    const query = nextParams.toString();
    router.replace(
      query
        ? `/bracket-challenge/${encodeURIComponent(
            contestId,
          )}/bracket?${query}`
        : `/bracket-challenge/${encodeURIComponent(
            contestId,
          )}/bracket`,
      { scroll: false },
    );
  }

  async function saveSelection(selection: { gameKey: string; teamId: string } | { tiebreakerValue: number }) {
    if (saveInFlight.current || !editable) return;
    saveInFlight.current = true;
    const gameKey = "gameKey" in selection ? selection.gameKey : null;
    setSavingGameKey(gameKey);
    setSavingTiebreaker(gameKey === null);
    setSaveError("");

    try {
      const response = await fetch("/api/bracket-challenge/contests/" + encodeURIComponent(contestId) + "/master-bracket", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...selection, entrantId: selectedEntrantId, bracketNumber }),
      });
      const result = await response.json() as {
        error?: string;
        picks?: Record<string, string>;
        tiebreakerValue?: number | null;
      };
      if (!response.ok || !result.picks) throw new Error(result.error ?? "Unable to save this change.");
      setPicks(result.picks);
      setSavedSelection(true);
      if ("tiebreakerValue" in selection) {
        setTiebreakerValue(result.tiebreakerValue == null ? "" : String(result.tiebreakerValue));
      }
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : "Unable to save this change.");
      setLoading(true);
      setReload((current) => current + 1);
    } finally {
      setSavingGameKey(null);
      setSavingTiebreaker(false);
      saveInFlight.current = false;
    }
  }

  function handlePick(gameKey: string, teamId: string) {
    void saveSelection({ gameKey, teamId });
  }

  function handleTiebreakerSave() {
    const parsed = Number(tiebreakerValue);
    if (!tiebreakerValue.trim() || !Number.isInteger(parsed) || parsed < 0 || parsed > 999) {
      setSaveError("Championship total must be a whole number from 0 to 999.");
      return;
    }
    void saveSelection({ tiebreakerValue: parsed });
  }

  function handlePrint(nextMode: "filled" | "blank") {
    setPrintMode(nextMode);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => window.print());
    });
  }

  async function handleAddManagedEntrant(displayName: string) {
    const response = await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/master-bracket`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "createManagedEntrant", displayName }),
    });
    const result = await response.json() as { error?: string; entrant?: { id: string; kind: "account" | "managed"; displayName: string } };
    if (!response.ok || !result.entrant) throw new Error(result.error ?? "Unable to add entrant.");
    setEntrants((current) => [...current, result.entrant!]);
    selectBracket(result.entrant.id, 1);
  }

  const competition =
    data?.competition;
  const contest = data?.contest;
  const games = data?.games ?? [];
  const teams = data?.teams ?? [];
  const contestLocked = entryFrozen || Boolean(
    contest &&
      (["locked", "in_progress", "final"].includes(contest.status) ||
        (contest.lockAt && new Date(contest.lockAt).getTime() <= clock)),
  );
  const viewingFrozenEntry = entryFrozen || Boolean(entryIdFromUrl);
  const displayBracketName = contest?.maxBracketsPerEntrant === 1 && !bracketName ? "" : bracketDisplayLabel(loadedBracketNumber, bracketName);
  const savingSelection = Boolean(savingGameKey || savingTiebreaker);
  const editable = !loading && !viewingFrozenEntry && Boolean(masterBracketId) && contest?.status === "open" && !contestLocked;
  const canAddEntrant = contest?.managedEntrantsAllowed && !loading && !viewingFrozenEntry && !entryFrozen && !savingSelection &&
    canAddManagedBracketEntrant({ contestStatus: contest.status, contestLockAt: contest.lockAt }, new Date(clock));
  const editableGameKeys = new Set(viewingFrozenEntry ? [] : games.filter((game) => contest && canEditBracketGame({ contest: { contestStatus: contest.status, contestLockAt: contest.lockAt }, gameLockAt: game.lockAt, gameStatus: game.status, now: new Date(clock) })).map((game) => game.gameKey));
  const completedPicks =
    games.filter((game) =>
      Boolean(picks[game.gameKey]),
    ).length;
  const viewedEntrantName =
    loadedEntrantName ??
    entrants.find((entrant) => entrant.id === selectedEntrantId)?.displayName ??
    "Your bracket";
  const printingBlankBracket = printMode === "blank";
  useEffect(() => {
    if (!loading && contestLocked && selectedEntryId && String(selectedEntryId) !== entryIdFromUrl) {
      router.replace(`/bracket-challenge/${encodeURIComponent(contestId)}/bracket?entryId=${selectedEntryId}`, { scroll: false });
    }
  }, [loading, contestLocked, selectedEntryId, entryIdFromUrl, contestId, router]);

  return (
    <main className="bracket-print-page min-h-screen bg-slate-950 px-3 py-5 pb-24 text-slate-100 sm:px-4 sm:py-6 sm:pb-6">
      <div className="mx-auto max-w-7xl space-y-6">
        <AppNav />

        <Link
          href="/bracket-challenge"
          className="bracket-screen-only inline-flex text-sm font-bold text-blue-300 transition hover:text-blue-200"
        >
          ← Bracket Challenge
        </Link>

        {loading ? (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-sm text-slate-400">
            Loading challenge…
          </section>
        ) : error ? (
          <section className="rounded-2xl border border-red-500/30 bg-red-950/20 p-5 text-sm text-red-200">
            {error}
          </section>
        ) : competition &&
          contest ? (
          <>
            <Link className="bracket-screen-only text-sm font-bold text-blue-300" href={`/bracket-challenge/${encodeURIComponent(contestId)}/live?${selectedEntryId && contestLocked ? new URLSearchParams({ entryId: String(selectedEntryId) }) : entryIdFromUrl ? new URLSearchParams({ entryId: entryIdFromUrl }) : new URLSearchParams({ entrantId: selectedEntrantId, bracket: String(loadedBracketNumber) })}`}>Live Scores · implications for this bracket →</Link>
            <section className="bracket-screen-only rounded-3xl border border-blue-500/30 bg-gradient-to-br from-slate-900 via-slate-900 to-blue-950 p-5 shadow-xl sm:p-7">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-black uppercase tracking-[0.2em] text-blue-300">
                    {competition.season} ·
                    College Football
                  </div>

                  <h1 className="mt-2 text-3xl font-black tracking-tight text-white sm:text-4xl">
                    {competition.name}
                  </h1>

                  <p className="mt-2 text-sm text-slate-300">
                    12-team playoff ·
                    11 games ·{" "}
                    {data?.group?.name}
                  </p>
                </div>

                <span className="rounded-full bg-blue-300/10 px-3 py-1.5 text-[10px] font-black uppercase tracking-wide text-blue-200">
                  {statusLabel(
                    contest.status,
                  )}
                </span>
              </div>
            </section>

            <section className="bracket-print-shell rounded-2xl border border-slate-800 bg-slate-950/40">
              <div className="bracket-screen-only border-b border-slate-800 px-4 py-4 sm:px-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-black uppercase tracking-[0.18em] text-blue-300">
                      {viewedEntrantName}&apos;s bracket
                    </div>
                    <h2 className="mt-1 text-xl font-black text-white">
                      {completedPicks} of {games.length} picks {games.length > 0 && completedPicks === games.length ? "· Complete" : ""}
                    </h2>
                    <div className="mt-3 flex max-w-full flex-wrap items-center gap-2">
                      {contestLocked && frozenSubjects.length > 0 && <select aria-label="Viewing bracket" value={selectedEntryId ?? ""} onChange={(event) => router.replace(`/bracket-challenge/${encodeURIComponent(contestId)}/bracket?entryId=${event.target.value}`, { scroll: false })} className="min-h-11 max-w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-sm text-slate-100">
                        {selectedEntryId === null && <option value="">Choose a bracket</option>}
                        {frozenSubjects.map((subject) => <option key={subject.entryId} value={subject.entryId}>{subject.label}</option>)}
                      </select>}
                      {!contestLocked && !viewingFrozenEntry && <select aria-label="Entrant" disabled={savingSelection} value={selectedEntrantId} onChange={(event) => { selectBracket(event.target.value, 1); }} className="max-w-full min-w-0 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs font-bold text-slate-100">
                        {entrants.map((entrant) => <option key={entrant.id} value={entrant.id}>{entrant.displayName}{entrant.kind === "managed" ? " (managed)" : ""}</option>)}
                      </select>}
                      <span className="inline-flex max-w-full min-w-0 items-center gap-1">
                        {!viewingFrozenEntry && contest.maxBracketsPerEntrant > 1 ? <select aria-label="Bracket number" disabled={savingSelection} value={bracketNumber} onChange={(event) => selectBracket(selectedEntrantId, Number(event.target.value))} className="max-w-[13rem] min-w-0 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs font-bold text-slate-100">
                          {Array.from({ length: contest.maxBracketsPerEntrant }, (_, index) => index + 1).map((number) => <option key={number} value={number}>{bracketDisplayLabel(number, bracketNames[number])}</option>)}
                        </select> : <span className="min-w-0 truncate text-xs font-bold text-slate-200">{displayBracketName}</span>}
                        {masterBracketId && canRename ? <EditNameButton label={bracketDisplayLabel(loadedBracketNumber, bracketName)} onClick={() => setNameDialog("rename")} /> : null}
                      </span>
                      {canAddEntrant ? <button type="button" onClick={() => setNameDialog("entrant")} className="rounded-lg border border-blue-400/50 px-2 py-1.5 text-xs font-black text-blue-200">Add entrant</button> : null}
                    </div>
                  </div>

                  <div className="flex rounded-xl border border-slate-700 bg-slate-900 p-1">
                    <button
                      type="button"
                      onClick={() =>
                        setView("picks")
                      }
                      className={`rounded-lg px-3 py-2 text-xs font-black transition ${
                        view === "picks"
                          ? "bg-blue-500 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {contestLocked ? "Round View" : "Make Picks"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setView("bracket")
                      }
                      className={`rounded-lg px-3 py-2 text-xs font-black transition ${
                        view === "bracket"
                          ? "bg-blue-500 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      Bracket View
                    </button>
                  </div>
                </div>

                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-blue-400 transition-all"
                    style={{
                      width: `${
                        games.length
                          ? Math.round(
                              (completedPicks /
                                games.length) *
                                100,
                            )
                          : 0
                      }%`,
                    }}
                  />
                </div>

                <p className="mt-3 text-sm text-slate-400">
                  {viewingFrozenEntry
                    ? "Viewing the entrant’s frozen contest bracket."
                    : contestLocked
                    ? "This bracket is locked. Your submitted picks can no longer be changed."
                    : contest.status !== "open"
                    ? "This contest is preparing to open."
                    : "Picks save automatically. You can change them until the contest locks."}
                </p>
                {deadline && !contestLocked && <p className="mt-1 text-xs text-slate-400">Locks {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(deadline))} (local time)</p>}
              </div>

              <div className="p-4 sm:p-5">
                <div className="bracket-screen-only mb-4 flex flex-wrap items-center justify-between gap-2">
                  <span role="status" className="text-xs font-bold text-slate-400">
                    {masterBracketId
                      ? (contestLocked || viewingFrozenEntry)
                        ? [displayBracketName, "Locked"].filter(Boolean).join(" · ")
                        : `${displayBracketName ? `${displayBracketName} · ` : ""}${savingSelection ? "Saving…" : saveError ? "Save failed" : savedSelection ? "Changes saved" : completedPicks ? "Picks saved" : "Autosave ready"}`
                      : contestLocked ? "Choose a frozen bracket" : `Preparing Bracket #${loadedBracketNumber}…`}
                  </span>

                  {saveError ? (
                    <span className="text-xs font-bold text-red-300">
                      {saveError}
                    </span>
                  ) : null}
                </div>

                {view === "picks" ? (
                  <BracketMakePicks
                    games={games}
                    teams={teams}
                    picks={picks}
                    editable={editable && !savingSelection}
                    editableGameKeys={editableGameKeys}
                    savingGameKey={
                      savingGameKey
                    }
                    onPick={handlePick}
                    championshipTiebreaker={{
                      decidesRank: usesChampionshipTiebreaker(frozenRules ?? contest.rulesSnapshot),
                      value: tiebreakerValue,
                      readOnly: contestLocked,
                      disabled: !editable || savingSelection,
                      saving: savingTiebreaker,
                      onChange: setTiebreakerValue,
                      onSave: () => void handleTiebreakerSave(),
                    }}
                  />
                ) : (
                  <>
                    <div className="bracket-print-header">
                      <div className="bracket-print-brand">
                        <img src="/logos/logo_all_sports.png" alt="111 Sports" />
                        <p>111 Sports · Bracket Challenge</p>
                      </div>
                      <h1>{competition.name}</h1>
                      <p>{printingBlankBracket ? "Blank Bracket" : [viewedEntrantName, displayBracketName].filter(Boolean).join(" · ")}</p>
                    </div>
                    <div className="bracket-screen-only flex flex-wrap justify-end gap-2 pb-3">
                      <button type="button" onClick={() => handlePrint("filled")} className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-black text-slate-200 transition hover:border-blue-400 hover:text-white">
                        Print / Save PDF
                      </button>
                      <button type="button" onClick={() => handlePrint("blank")} className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-black text-slate-200 transition hover:border-blue-400 hover:text-white">
                        Print Blank Bracket
                      </button>
                    </div>
                    <BracketTopologyPreview
                      games={games}
                      teams={teams}
                      picks={printingBlankBracket ? {} : picks}
                      editable={!printingBlankBracket && editable && !savingSelection}
                      editableGameKeys={editableGameKeys}
                      savingGameKey={savingGameKey}
                      onPick={handlePick}
                      tiebreakerValue={printingBlankBracket || tiebreakerValue === "" ? null : Number(tiebreakerValue)}
                      blankPrint={printingBlankBracket}
                    />
                    {!printingBlankBracket && insights ? <section className="bracket-screen-only mt-4 border-t border-slate-800 pt-3 text-sm text-slate-300">
                      <h2 className="font-black text-white">Insights{displayBracketName ? " · " + displayBracketName : ""}</h2>
                      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
                        {insights.identity.championPick ? <span>Champion pick: {insights.teamNames[insights.identity.championPick] ?? insights.identity.championPick}</span> : null}
                        <span>{insights.identity.selectedPicks} of {insights.identity.totalGames} picks made</span>
                        {insights.identity.alivePicks !== null ? <span>{insights.identity.alivePicks} picks alive · {insights.identity.bustedPicks} busted</span> : null}
                        {insights.pool && insights.identity.championPick ? <span>{insights.pool.champion.find((team) => team.teamId === insights.identity.championPick)?.count ?? 0} of {insights.pool.totalBrackets} brackets picked {insights.teamNames[insights.identity.championPick] ?? insights.identity.championPick} to win</span> : null}
                      </div>
                    </section> : null}
                  </>
                )}
              </div>
            </section>
          </>
        ) : null}
        {nameDialog === "rename" ? <TextEntryDialog
          key={`rename:${masterBracketId}`}
          title="Rename bracket"
          label="Bracket name"
          description="Leave blank to use the default bracket number."
          initialValue={bracketName ?? ""}
          submitLabel="Save"
          onSubmit={handleRename}
          onClose={() => setNameDialog(null)}
        /> : null}
        {nameDialog === "entrant" ? <TextEntryDialog
          key="create-managed-entrant"
          title="Add entrant"
          label="Entrant name"
          description={contest?.status === "setup" ? "Add someone you manage now. You can make their picks once the contest opens." : "Create a bracket for someone you manage."}
          submitLabel="Add entrant"
          emptyError="Enter an entrant name."
          onSubmit={handleAddManagedEntrant}
          onClose={() => setNameDialog(null)}
        /> : null}
      </div>
    </main>
  );
}
