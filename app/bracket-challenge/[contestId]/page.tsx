"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import BracketGamesToWatch from "@/components/bracket/BracketGamesToWatch";
import ExpandableExplanation from "@/components/bracket/ExpandableExplanation";
import AppNav from "@/components/AppNav";
import TeamAvatar from "@/components/ui/TeamAvatar";
import EditNameButton from "@/components/ui/EditNameButton";
import TextEntryDialog from "@/components/ui/TextEntryDialog";
import { bracketChallengeRoutes, bracketEntrantProfileHref } from "@/lib/bracket/navigation";
import { bracketDisplayLabel } from "@/lib/bracket/names";
import { bracketScoringPending } from "@/lib/bracket/resultReadiness";
import { usesChampionshipTiebreaker } from "@/lib/bracket/ranking";
import CfpFieldSetup from "./CfpFieldSetup";

type Data = {
  detail: {
    group: { id: string; name: string };
    games?: { status: string; winnerTeamId: string | null; metadata?: Record<string, unknown> }[];
    canAdministerGroup: boolean;
    canManageCompetitionField: boolean;
    contest: { status: string; lockAt: string | null; maxBracketsPerEntrant: number; rulesSnapshot: Record<string, unknown> };
    competition: { id: number; name: string; season: number; formatKey: string };
  };
  picksVisible: boolean;
  poolVisibility: "pre_lock" | "freezing" | "available";
  rounds: { key: string; label: string; gameCount: number }[];
  championshipTotal?: number | null;
  participation: { entryId: number; entrantId: string; entrantName: string; entrantKind: string; avatarUrl: string | null; bracketNumber: number; bracketName: string | null; completionState: "in_progress" | "complete" | "locked"; isMine: boolean }[];
  personalSummary: { totalBrackets: number; completeBrackets: number };
  standings: { entryId: number; entrantId: string; rank: number; entrantName: string; entrantKind: string; avatarUrl: string | null; bracketNumber: number; bracketName: string | null; entryStatus?: string; completionState?: "in_progress" | "complete" | "locked"; pointsEarned: number; maxPossibleScore: number; correctPicks: number; pendingPicks: number; eliminatedPicks: number; championPick: string | null; tiebreakerPrediction: number | null; tiebreakerDistance: number | null; canViewBracket: boolean }[];
};

type EntrantIdentity = { entrantId: string; entrantName: string; avatarUrl: string | null; bracketNumber: number; bracketName: string | null };

const detailLinkClass = "inline-flex min-h-11 items-center rounded-lg text-sm font-semibold text-blue-300 transition hover:text-blue-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400";

function EntrantRowName({ entry }: { entry: EntrantIdentity }) {
  return <span className="flex min-w-0 flex-1 items-center gap-2">
    <span className="shrink-0"><TeamAvatar teamName={entry.entrantName} avatarUrl={entry.avatarUrl} useLegacyFallback={false} size="sm" /></span>
    <span className="min-w-0 break-words text-sm font-bold text-slate-100">{entry.entrantName}{entry.bracketName || entry.bracketNumber > 1 ? ` · ${bracketDisplayLabel(entry.bracketNumber, entry.bracketName)}` : ""}</span>
  </span>;
}

function EntrantProfileLink({ entry, contestId }: { entry: EntrantIdentity; contestId: string }) {
  return <Link href={bracketEntrantProfileHref(entry.entrantId, contestId)}
    aria-label={`Open ${entry.entrantName}'s Bracket Profile`} className={detailLinkClass}>View profile</Link>;
}

function EntrantBracketLinks({ contestId, selection, insights }: {
  contestId: string; selection: URLSearchParams; insights: boolean;
}) {
  const routes = bracketChallengeRoutes(contestId);
  return <>
    <Link className={detailLinkClass} href={`${routes.bracket}?${selection}`}>View bracket</Link>
    {insights && <Link className={detailLinkClass} href={`${routes.insights}?${selection}`}>View insights</Link>}
  </>;
}

const label = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
function scoring(snapshot: Record<string, unknown>, key: string) {
  const raw = snapshot.scoring as Record<string, unknown> | undefined;
  const points = (raw?.roundPoints ?? raw?.round_points ?? raw) as Record<string, unknown> | undefined;
  return typeof points?.[key] === "number" ? points[key] : null;
}
function completionLabel(state: "in_progress" | "complete" | "locked") {
  if (state === "complete") return "Complete";
  if (state === "locked") return "Locked";
  return "In progress";
}

export default function BracketChallengeHomePage() {
  const { contestId } = useParams<{ contestId: string }>();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [showFieldTools, setShowFieldTools] = useState(false);
  const [renameEntry, setRenameEntry] = useState<Data["participation"][number] | null>(null);

  async function renameParticipationBracket(name: string) {
    if (!renameEntry) return;
    const response = await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/master-bracket`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rename", entrantId: renameEntry.entrantId, bracketNumber: renameEntry.bracketNumber, name }),
    });
    const result = await response.json() as { name?: string | null; error?: string };
    if (!response.ok) throw new Error(result.error ?? "Unable to rename bracket.");
    setData((current) => current ? {
      ...current,
      participation: current.participation.map((entry) => entry.entryId === renameEntry.entryId ? { ...entry, bracketName: result.name ?? null } : entry),
    } : current);
  }

  const editingName = renameEntry !== null;
  useEffect(() => {
    if (editingName) return;
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/leaderboard`,
          { cache: "no-store", signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Unable to load Bracket Challenge.");
        if (!controller.signal.aborted) {
          setData(result as Data);
          setError("");
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load Bracket Challenge.");
      } finally {
        inFlight = false;
      }
    }
    void load();
    const timer = window.setInterval(() => { void load(); }, 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [contestId, editingName]);

  if (!data && !error) return <main className="min-h-screen bg-slate-950 px-3 py-5 pb-24 text-slate-100 sm:px-4 sm:py-6"><div className="mx-auto max-w-5xl space-y-6"><AppNav /><p className="mt-5 text-sm text-slate-400">Loading challenge…</p></div></main>;
  if (!data) return <main className="min-h-screen bg-slate-950 px-3 py-5 pb-24 text-slate-100 sm:px-4 sm:py-6"><div className="mx-auto max-w-5xl space-y-6"><AppNav /><p className="mt-5 rounded-xl border border-red-500/30 bg-red-950/20 p-4 text-sm text-red-200">{error}</p></div></main>;

  const { detail } = data;
  const scoreSummary = data.rounds.map((round) => {
    const points = scoring(detail.contest.rulesSnapshot, round.key);
    return points === null ? null : `${round.label} ${points}`;
  }).filter((value): value is string => Boolean(value));
  const maxPoints = data.rounds.reduce((total, round) => total + round.gameCount * (scoring(detail.contest.rulesSnapshot, round.key) ?? 0), 0);
  const tiebreakerEnabled = usesChampionshipTiebreaker(detail.contest.rulesSnapshot);
  const localDeadline = detail.contest.lockAt && new Date(detail.contest.lockAt).getTime() > 0
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(detail.contest.lockAt))
    : null;
  const personalCompletion = data.personalSummary.totalBrackets === 0
    ? "No admitted brackets yet"
    : data.personalSummary.totalBrackets === 1
      ? data.personalSummary.completeBrackets === 1 ? "Bracket complete" : "Bracket in progress"
      : `${data.personalSummary.completeBrackets} of ${data.personalSummary.totalBrackets} brackets complete`;
  const visibleStatus = data.poolVisibility !== "pre_lock" && ["setup", "open"].includes(detail.contest.status)
    ? "locked" : detail.contest.status;
  const participationScroll = data.participation.length > 12 ? "max-h-[34rem] overflow-y-auto pr-1" : "";

  return (
    <main className="min-h-screen bg-slate-950 px-3 py-5 pb-24 text-slate-100 sm:px-4 sm:py-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <AppNav />

        <div className="mt-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.18em] text-blue-300">Bracket Challenge · {detail.group.name}</p>
            <h1 className="mt-1 text-2xl font-black tracking-tight text-white sm:text-3xl">{detail.competition.name}</h1>
            <p className="mt-1 text-sm text-slate-400">{detail.competition.season} season</p>
          </div>
          <span className="rounded-full bg-blue-300/10 px-3 py-1.5 text-[10px] font-black uppercase tracking-wide text-blue-200">{label(visibleStatus)}</span>
        </div>

        <div className="space-y-1 text-sm text-slate-300">
          {scoreSummary.length > 0 && <p>{scoreSummary.join(" · ")} points per correct pick · {maxPoints} maximum</p>}
          <p>Up to {detail.contest.maxBracketsPerEntrant} {detail.contest.maxBracketsPerEntrant === 1 ? "bracket" : "brackets"} per entrant · Picks save automatically{localDeadline && <> · Deadline {localDeadline} (local time)</>}</p>
          {tiebreakerEnabled && <p>Optional tiebreaker: closest prediction of the combined final championship score. Equal distances share a rank.</p>}
        </div>
        {detail.games?.some((game) => bracketScoringPending(game.status, game.winnerTeamId, game.metadata)) &&
          <p role="status" className="text-sm text-amber-200">Updating brackets after an official result.</p>}
        {detail.competition.formatKey === "cfp" && detail.contest.status !== "setup" ?
          <BracketGamesToWatch contestId={contestId} groupId={detail.group.id} /> : null}
        <section className="mt-5">
          {!data.picksVisible ? (
            <>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div><h2 className="text-xl font-black text-white">Your bracket</h2><p className="mt-1 text-sm text-slate-400">Make or finish picks before the contest locks.</p></div>
                <Link href={`/bracket-challenge/${contestId}/bracket`} className="rounded-xl bg-blue-500 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-blue-400">Go to bracket</Link>
              </div>
              <p className="mt-3 text-sm font-semibold text-slate-300">{personalCompletion}</p>
              <div className="mt-7"><h2 className="text-xl font-black text-white">Leaderboard</h2><p className="mt-1 text-sm text-slate-400">{data.poolVisibility === "freezing" ? "Frozen brackets are being prepared. Pool standings will appear when every entry is ready." : "Bracket participation is visible; picks remain private until lock."}</p></div>
              <div className={`mt-4 divide-y divide-slate-800 border-y border-slate-800 ${participationScroll}`}>
                {data.participation.length ? data.participation.map((entry) =>
                  <ExpandableExplanation key={`${contestId}:${entry.entryId}`} rowClassName="py-2" detailClassName="pl-10 text-slate-400"
                    summary={<span className="flex min-w-0 items-center justify-between gap-2">
                      <EntrantRowName entry={entry} />
                      <span className="shrink-0 text-right text-xs font-medium text-slate-400">{completionLabel(entry.completionState)}</span>
                    </span>}>
                    {entry.entrantKind === "managed" && <p className="text-xs">Managed entrant</p>}
                    <div className="flex flex-wrap items-center gap-x-4">
                      <EntrantProfileLink entry={entry} contestId={contestId} />
                      {entry.isMine && data.poolVisibility === "pre_lock" && <EntrantBracketLinks contestId={contestId}
                        selection={new URLSearchParams({ entrantId: entry.entrantId, bracket: String(entry.bracketNumber) })}
                        insights={detail.competition.formatKey === "cfp"} />}
                      {entry.isMine ? <EditNameButton label={bracketDisplayLabel(entry.bracketNumber, entry.bracketName)} onClick={() => setRenameEntry(entry)} /> : null}
                    </div>
                  </ExpandableExplanation>
                ) : <p className="py-4 text-sm text-slate-400">No brackets have been admitted yet.</p>}
              </div>
              <p className="mt-4 text-xs text-slate-500">{data.poolVisibility === "freezing" ? "Pool insights are pending the complete frozen cohort." : "Picks and championship totals remain private until the contest lock."}</p>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-xl font-black text-white">Leaderboard</h2><p className="mt-1 text-sm text-slate-400">{data.championshipTotal != null
                ? `Official championship total: ${data.championshipTotal}. Closest predictions break ties on bracket points.`
                : tiebreakerEnabled ? "Equal points share a rank until an official championship total is available." : "Equal points share a rank."}</p></div><Link href={`/bracket-challenge/${contestId}/bracket`} className="text-sm font-bold text-blue-300 transition hover:text-blue-200">My bracket</Link></div>
              <div role="group" aria-label="Bracket standings" className="mt-4 divide-y divide-slate-800 border-y border-slate-800">
                {data.standings.map((entry) =>
                  <ExpandableExplanation key={`${contestId}:${entry.entryId}`} rowClassName="py-2" detailClassName="pl-9 text-slate-400"
                    summary={<span className="flex min-w-0 items-center gap-2 sm:gap-3">
                      <span className="w-7 shrink-0 text-center text-base font-black tabular-nums text-blue-300">{entry.rank}</span>
                      <EntrantRowName entry={entry} />
                      <span className="shrink-0 text-right text-lg font-black tabular-nums text-white">{entry.pointsEarned}</span>
                    </span>}>
                    <p className="mb-2 text-xs">{entry.entrantKind === "managed" ? "Managed entrant" : "Account entrant"}{entry.completionState ? ` · ${completionLabel(entry.completionState)}` : entry.entryStatus ? ` · ${entry.entryStatus}` : ""}</p>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
                      <div><dt>Maximum possible</dt><dd className="font-bold text-slate-100">{entry.maxPossibleScore}</dd></div>
                      <div><dt>Correct picks</dt><dd className="font-bold text-slate-100">{entry.correctPicks}</dd></div>
                      <div><dt>Alive</dt><dd className="font-bold text-slate-100">{entry.pendingPicks}</dd></div>
                      <div><dt>Eliminated</dt><dd className="font-bold text-slate-100">{entry.eliminatedPicks}</dd></div>
                    </dl>
                    {entry.championPick && <p className="mt-3 text-xs">Champion: <span className="font-bold text-slate-100">{entry.championPick}</span></p>}
                    {data.championshipTotal != null && <p className="mt-1 text-xs">{entry.tiebreakerPrediction == null ? "No tiebreaker prediction" : `Prediction ${entry.tiebreakerPrediction} · ${entry.tiebreakerDistance} away`}</p>}
                    <div className="mt-1 flex flex-wrap items-center gap-x-4">
                      {entry.canViewBracket && <EntrantBracketLinks contestId={contestId} selection={new URLSearchParams({ entryId: String(entry.entryId) })}
                        insights={detail.competition.formatKey === "cfp"} />}
                      <EntrantProfileLink entry={entry} contestId={contestId} />
                    </div>
                  </ExpandableExplanation>
                )}
              </div>
            </>
          )}
        </section>


        {detail.canManageCompetitionField && detail.competition.formatKey === "cfp" && <section className="mt-8 border-t border-amber-400/20 pt-5"><button type="button" onClick={() => setShowFieldTools((current) => !current)} className="text-xs font-bold text-amber-300 transition hover:text-amber-200">{showFieldTools ? "Hide" : "Show"} super-admin global CFP field tools</button>{showFieldTools && <CfpFieldSetup competitionId={detail.competition.id} />}</section>}
        {renameEntry ? <TextEntryDialog
          key={`participation:${renameEntry.entryId}`}
          title="Rename bracket"
          label="Bracket name"
          description="Leave blank to use the default bracket number."
          initialValue={renameEntry.bracketName ?? ""}
          submitLabel="Save"
          onSubmit={renameParticipationBracket}
          onClose={() => setRenameEntry(null)}
        /> : null}
      </div>
    </main>
  );
}
