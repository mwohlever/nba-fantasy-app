"use client";

import { probabilityGameChange } from "@/lib/bracket/probabilityHistory";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { LiveScoreGame } from "@/components/live-scores/LiveScoreCard";
import type { ImplicationSelection, ImplicationSubject, ImplicationsResponse } from "@/lib/bracket/gameImplications.server";
import { implicationSelectionQuery, matchesImplicationContext, implicationLockConsistent, implicationReadStamp } from "@/lib/bracket/implicationsContext";
import { parseBracketLiveState, resolveImplicationSubject, selectionForSubject } from "@/lib/bracket/liveState";
import ExpandableExplanation from "./ExpandableExplanation";
import { competitionStory } from "@/lib/bracket/competitionStory";
import { gameImplicationsNarrative } from "@/lib/bracket/implicationsNarrative";
import { conditionalPlacementSwing, placementFocus, placementLabel, placementPhrase, probabilityChange, probabilityPercent, unavailableProbabilityMessage } from "@/lib/bracket/probabilityPresentation";

export type ImplicationsDataSource = {
  version: string;
  list: (signal: AbortSignal) => Promise<ImplicationsResponse>;
  analyze: (selection: ImplicationSelection, gameId: string, signal: AbortSignal) => Promise<ImplicationsResponse>;
};

export default function BracketGameImplications({ contestId, gameId, selection, selectionRequested = Boolean(selection), onSelectionChange, game, refreshKey = 0, source, officialVersion, officialFinal }: {
  contestId: string; gameId?: string; selection: ImplicationSelection | null; selectionRequested?: boolean;
  onSelectionChange: (subject: ImplicationSubject | null, replace?: boolean) => void; game: LiveScoreGame | null;
  refreshKey?: number;
  source?: ImplicationsDataSource;
  officialVersion?: string; officialFinal?: boolean;
}) {
  const [cohort, setCohort] = useState<{ contestId: string; subjects: ImplicationSubject[]; stamp: string;
    resultsVersion?: string; poolState: ImplicationsResponse["poolState"] | null; locked: boolean | null } | null>(null);
  const [listFailure, setListFailure] = useState<{ contestId: string; message: string } | null>(null);
  const [result, setResult] = useState<{ key: string; data: ImplicationsResponse } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const subjects = useMemo(() => cohort?.contestId === contestId ? cohort.subjects : [], [cohort, contestId]);
  const selected = resolveImplicationSubject(subjects, selection, selectionRequested);
  const query = selected ? implicationSelectionQuery(selectionForSubject(selected)).toString() : "";
  const effectiveSelection = useMemo(() => parseBracketLiveState(query).selection, [query]);
  const visibilityKey = cohort?.contestId === contestId ? `${cohort.locked}:${cohort.poolState}` : "loading";
  const resultsVersion = cohort?.contestId === contestId ? cohort.resultsVersion : undefined;
  const key = `${contestId}:${gameId}:${query}:${source?.version ?? "official"}:${visibilityKey}:${resultsVersion ?? ""}:${officialVersion ?? ""}`;
  const providerStatus = game?.status;

  const acceptSubjects = useCallback((data: ImplicationsResponse) => {
    const stamp = implicationReadStamp(data);
    setCohort((current) => {
      if (current?.contestId === contestId && current.stamp > stamp) return current;
      const poolState = data.poolState ?? (current?.contestId === contestId ? current.poolState : null);
      const locked = data.contestLock?.locked ?? (current?.contestId === contestId ? current.locked : null);
      const resultsVersion = data.freshness?.resultsVersion;
      return current?.contestId === contestId && current.resultsVersion === resultsVersion && current.stamp === stamp && current.poolState === poolState && current.locked === locked && JSON.stringify(current.subjects) === JSON.stringify(data.subjects)
        ? current : { contestId, subjects: data.subjects, stamp, poolState, locked, resultsVersion };
    });
  }, [contestId]);

  useEffect(() => {
    if (!gameId) return;
    const controller = new AbortController();
    let inFlight = false;
    async function loadList() {
      if (inFlight) return;
      inFlight = true;
      try {
        const data = source ? await source.list(controller.signal) : await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/implications`, { cache: "no-store", signal: controller.signal })
          .then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || "Unable to load brackets."); return body as ImplicationsResponse; });
        if (data.contestId !== contestId || !implicationLockConsistent(data)) throw new Error("Contest context changed. Refresh the bracket list.");
        if (!controller.signal.aborted) { setListFailure(null); acceptSubjects(data); }
      } catch (error) {
        if (!controller.signal.aborted) { setCohort(null); setListFailure({ contestId, message: error instanceof Error ? error.message : "Unable to load brackets." }); }
      } finally { inFlight = false; }
    }
    void loadList();
    // Access/readiness can change at the deadline even with no viewed bracket or provider status change.
    const timer = window.setInterval(() => { void loadList(); }, providerStatus === "in" || providerStatus === "post" ? 20_000 : 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [contestId, gameId, retry, refreshKey, source, providerStatus, acceptSubjects]);

  useEffect(() => {
    if (selected && (!selectionRequested || !selection || (selection.entryId !== undefined ? selection.entryId !== selected.entryId : selection.entrantId !== selected.entrantId || selection.bracketNumber !== selected.bracketNumber))) onSelectionChange(selected, true);
  }, [selectionRequested, selection, selected, onSelectionChange]);

  useEffect(() => {
    if (!query || !gameId) return;
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        let data: ImplicationsResponse;
        if (source) data = await source.analyze(effectiveSelection!, gameId!, controller.signal);
        else {
          const response = await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/implications?${query}&gameId=${encodeURIComponent(gameId!)}`, { cache: "no-store", signal: controller.signal });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "Unable to load implications.");
          data = body;
        }
        if (!matchesImplicationContext(data, contestId, gameId!, effectiveSelection!)) throw new Error("Bracket context changed. Select the bracket again.");
        if (!controller.signal.aborted) {
          setFailure(null); setResult({ key, data });
          acceptSubjects(data);
        }
      } catch (error) {
        if (!controller.signal.aborted) { setResult(null); setFailure({ key, message: error instanceof Error ? error.message : "Unable to load implications." }); }
      } finally { inFlight = false; }
    }
    void load();
    const timer = window.setInterval(() => { void load(); }, providerStatus === "in" || providerStatus === "post" ? 20_000 : 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [contestId, gameId, query, key, effectiveSelection, retry, providerStatus, refreshKey, source, acceptSubjects]);

  // Render gating hides a previous game/entry immediately, even if its request ignores abort.
  const matching = query && result?.key === key ? result.data : null;
  const data = matching && !(cohort?.contestId === contestId && cohort.stamp > implicationReadStamp(matching) &&
    (cohort.poolState !== null && cohort.poolState !== matching.poolState || matching.contestLock && cohort.locked !== matching.contestLock.locked)) ? matching : null;
  const error = failure?.key === key ? failure.message : "";
  const listError = listFailure?.contestId === contestId ? listFailure.message : "";
  const competition = data ? competitionStory(data) : null;
  const narrative = data ? gameImplicationsNarrative(data, game) : null;
  const probability = data?.poolState === "available" && data.contestLock?.locked && (!officialFinal || data.game?.officialWinner) && data.probability?.resultsVersion === data.freshness?.resultsVersion ? data.probability : undefined;
  const currentChance = probability?.forecast.status === "available" ? probability.forecast.entries.find((entry) => entry.entryId === data?.subject?.entryId) : undefined;
  const exactStanding = data?.competitionScenarios?.current.entries.find((row) => row.entryId === data?.subject?.entryId);
  const focus = currentChance ? conditionalPlacementSwing(probability?.forecast, currentChance.entryId, gameId ?? "", exactStanding?.eliminated === true)?.metric
    ?? placementFocus(currentChance, exactStanding?.eliminated === true) : null;
  const focusedChance = focus ? currentChance?.[focus] : null;
  const historicalChange = gameId && data?.game?.officialWinner && data.subject?.entryId != null
    ? probabilityGameChange(probability?.history ?? [], gameId, data.subject.entryId) : null;
  const conditional = probability?.forecast.status === "available" && !data?.game?.officialWinner ? probability.forecast.conditional.find((row) => row.gameId === gameId) : undefined;
  const refresh = () => { setFailure(null); setResult(null); setListFailure(null); setRetry((value) => value + 1); };
  if (!gameId) return <p className="p-4 text-sm text-slate-600">This development event isn’t part of the CFP bracket. Game implications are available on tournament games.</p>;
  return <div className="space-y-4 p-4 text-sm leading-relaxed text-slate-700" data-bracket-implications>
    <div>
      <label htmlFor="implications-bracket" className="mb-1 block text-xs font-bold text-slate-500">Viewing bracket</label>
      <select id="implications-bracket" value={selected?.masterBracketId ?? ""} onChange={(event) => onSelectionChange(subjects.find((row) => row.masterBracketId === event.target.value) ?? null)} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 sm:max-w-md">
        <option value="">Select a bracket…</option>
        {subjects.map((subject) => <option key={subject.masterBracketId} value={subject.masterBracketId}>{subject.label}{subject.snapshotStatus === "pending" ? " · Pending" : ""}</option>)}
      </select>
    </div>
    {listError || error ? <p role="alert" className="text-rose-700">{listError || error} <button className="font-bold underline" onClick={refresh}>Retry</button></p>
      : cohort?.contestId !== contestId ? <p role="status" className="text-slate-500">Loading brackets…</p>
        : !selected ? <p className="text-slate-600">{selectionRequested ? "That bracket is unavailable or private. Choose an available bracket above." : subjects.length ? "Choose whose bracket to explore. There isn’t a single personal bracket to select automatically." : "No viewable brackets are available yet."}</p>
          : !data ? <p role="status" className="text-slate-500">Loading implications…</p>
            : data.readiness === "field_pending" ? <p className="text-slate-600">Implications will be available after the tournament field is configured.</p>
            : !narrative ? <p className="text-slate-600">{selected.entrantName}’s locked picks are still being finalized. <button className="font-bold underline" onClick={refresh}>Refresh</button></p>
              : <>
                <header data-story-kind={narrative.story?.significance.primary.kind}>
                  <p className="mb-1 text-[10px] font-black uppercase tracking-widest text-sky-700">{data.game?.scoringPending ? "Updating brackets" : narrative.story?.phase === "official" ? "The aftermath" : narrative.story?.phase === "live" ? "As it stands" : narrative.story?.phase === "provider_final" ? "Updating brackets" : "Why this game matters"}</p>
                  <h2 className="text-xl font-black leading-snug text-slate-950">{competition?.headline ?? narrative.story?.main.headline}</h2>
                  {!competition?.headline && narrative.story?.main.body ? <p className="mt-2">{narrative.story.main.body}</p> : null}
                  {selected.snapshotStatus === "draft" ? <p className="mt-1 text-xs text-slate-500">Private draft · current contest rules</p> : null}
                </header>
                {focus && typeof focusedChance === "number" && <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2" aria-label={`Current chance of ${placementLabel[focus]}`}>
                  <div className="flex items-baseline justify-between gap-2"><span className="text-xs font-semibold">{probability?.forecast.status === "available" && probability.forecast.modelVersion === null ? `${placementLabel[focus]} result` : `Estimated chance of ${placementPhrase[focus]}`}</span><strong className="text-xl font-black tabular-nums text-slate-950">{probabilityPercent(focusedChance)}</strong></div>
                  {historicalChange && <p className="text-xs font-semibold">{historicalChange.reconstructed ? "Reconstructed after this game" : "After this game"}{focus !== "firstOrShared" ? " · Chance of 1st" : ""}: {probabilityPercent(historicalChange.previous)} → {probabilityPercent(historicalChange.current)} ({probabilityChange(historicalChange.current - historicalChange.previous)})</p>}
                  {focus !== "firstOrShared" && <p className="text-xs font-semibold text-slate-600">Out of contention for 1st. Still competing for finishing position.</p>}
                  <p className="text-xs text-slate-500">{focus === "firstOrShared" ? "Includes shared first." : "Includes shared ranks."} {conditional ? "Based on pregame ratings and official results." : probability?.forecast.status === "available" && probability.forecast.modelVersion !== null ? "Based on the latest official results and team ratings." : "Based on final standings."}</p>
                </div>}
                {exactStanding?.eliminated && !focus && <div className="text-xs text-slate-600">
                  <p>Best possible finish on points: #{exactStanding.bestRank}.</p>
                  {historicalChange && <p>{historicalChange.reconstructed ? "Reconstructed after this game" : "After this game"} · Chance of 1st: {probabilityPercent(historicalChange.previous)} → {probabilityPercent(historicalChange.current)} ({probabilityChange(historicalChange.current - historicalChange.previous)})</p>}
                </div>}
                {probability?.forecast.status === "unavailable" && <p className="text-xs text-slate-500">{unavailableProbabilityMessage(probability.forecast.reason)}</p>}
                {narrative.story?.showOutcomes ? <section aria-label="Possible outcomes" className="grid gap-3 sm:grid-cols-2">
                  {narrative.cards.map((card) => {
                    const chance = conditional?.outcomes.find((outcome) => outcome.teamId === card.teamId)?.entries.find((entry) => entry.entryId === data.subject?.entryId);
                    const outcomeChance = focus ? chance?.[focus] : null;
                    const difference = typeof outcomeChance === "number" && typeof focusedChance === "number" ? outcomeChance - focusedChance : 0;
                    const state = {
                      hypothetical: { label: "", tone: "border-slate-200 bg-slate-50", points: "Possible points this game" },
                      leading: { label: "Currently leading", tone: "border-sky-300 bg-sky-50", points: "Possible points this game" },
                      pending: { label: "Reported winner", tone: "border-amber-300 bg-amber-50", points: "Points pending" },
                      confirmed: { label: "Final", tone: "border-emerald-300 bg-emerald-50", points: "Points earned this game" },
                      alternate: { label: "What could have been", tone: "border-dashed border-slate-300 bg-white text-slate-500", points: "Would have earned" },
                    }[card.state];
                    return <article key={card.teamId} data-outcome-state={card.state} className={`rounded-xl border p-3 ${state.tone}`}>
                      <p className="min-h-4 text-[10px] font-bold uppercase tracking-wide">{state.label}</p>
                      <h3 className="font-bold">{card.title}</h3>
                      <dl className="mt-2 flex items-baseline justify-between gap-2">
                        <dt className="text-xs font-semibold">{state.points}</dt>
                        <dd className={`text-2xl font-black tabular-nums ${card.state === "confirmed" && card.points > 0 ? "text-emerald-800" : ""}`}>{card.points}</dd>
                      </dl>
                      {card.futureKept > 0 || card.futureLost > 0 ?
                        <dl className="mt-2 min-h-10 space-y-1 border-t border-slate-200 pt-2 text-xs">
                          {card.futureKept > 0 ? <div className="flex justify-between gap-2"><dt>{card.state === "confirmed" || card.state === "alternate" ? "Future points preserved" : "Future points still alive"}</dt><dd className="font-bold tabular-nums">{card.futureKept}</dd></div> : null}
                          {card.futureLost > 0 ? <div className="flex justify-between gap-2"><dt>Future points lost</dt><dd className={`font-bold tabular-nums ${card.state !== "alternate" ? "text-amber-800" : ""}`}>{card.futureLost}</dd></div> : null}
                        </dl> : null}
                      {focus && typeof outcomeChance === "number" && <div className="mt-2 border-t border-slate-200 pt-2" aria-label={`Conditional chance of ${placementLabel[focus]}`}>
                        <div className="flex items-baseline justify-between gap-2"><p className="text-xs font-semibold">Chance of {placementPhrase[focus]} if they win</p><strong className="text-lg font-black tabular-nums text-slate-950">{probabilityPercent(outcomeChance)}</strong></div>
                        <p className={`text-right text-xs font-bold tabular-nums ${difference > 1e-8 ? "text-emerald-700" : difference < -1e-8 ? "text-rose-700" : "text-slate-500"}`}>{probabilityChange(difference)}</p>
                      </div>}
                      {competition?.cards[card.teamId] ? competition.cardDetails[card.teamId] ? <ExpandableExplanation key={selected.masterBracketId} className="mt-2 border-t border-slate-200" rowClassName="text-xs font-semibold" detailClassName="text-slate-600"
                        summary={competition.cardDetails[card.teamId].summary}>
                        <p>{competition.cardDetails[card.teamId].explanation}</p>
                      </ExpandableExplanation> : <p className="mt-2 border-t border-slate-200 pt-2 text-xs font-semibold">{competition.cards[card.teamId]}</p> : null}
                    </article>;
                  })}
                </section> : null}
                {competition && !narrative.story?.championship ? <section aria-label="Group outlook" className="border-t border-slate-200 pt-3">
                  <ExpandableExplanation key={selected.masterBracketId} rowClassName="font-bold text-slate-950" detailClassName="text-slate-600 space-y-1" summary={competition.current}>
                    {competition.currentReason && competition.currentReason.length > 80 || competition.examplePath ? <>
                      {competition.currentReason && competition.currentReason.length > 80 && <p>{competition.currentReason}</p>}
                      {competition.examplePath && <p>Example winners for first on points {competition.examplePath}.</p>}
                    </> : null}
                  </ExpandableExplanation>
                  {competition.currentReason && competition.currentReason.length <= 80 && <p className="text-sm">{competition.currentReason}</p>}
                  {competition.necessaryReason && <p className="mt-1 text-sm">{competition.necessaryReason}</p>}
                  <p className="text-xs text-slate-600">Possible finish on points {competition.range}. {!competition.currentReason && competition.tiebreaker}</p>
                  {competition.historical ? <p className="text-xs text-slate-500">The alternate outcome uses only the results that set this matchup.</p> : null}
                </section> : null}
                {narrative.story?.championship ? <section aria-label="Championship recap" className="rounded-xl border border-sky-200 bg-sky-50 p-4">
                  <p className="text-xs font-black uppercase tracking-widest text-sky-700">National champions</p>
                  <p className="mt-1 text-2xl font-black text-slate-950">{narrative.story.championship.champion}</p>
                  {narrative.story.championship.runnerUp ? <p className="mt-1 text-sm">Runner-up: {narrative.story.championship.runnerUp}</p> : null}
                  {narrative.story.championship.score ? <p className="mt-1 font-bold">Final scoreboard: {narrative.story.championship.score}</p> : null}
                </section> : null}
                {!competition?.tiebreakerDecisive && narrative.story?.supports.length ? <div className="space-y-3 border-l-2 border-sky-200 pl-3">{narrative.story.supports.map((line) => <div key={line.id}><p className="font-bold text-slate-950">{line.headline}</p>{line.body ? <p className="mt-1 text-xs">{line.body}</p> : null}</div>)}</div> : null}
                {narrative.story?.recap.length ? <section aria-label="Confirmed contest recap" className="space-y-2 border-t border-slate-200 pt-3">{narrative.story.recap.map((line) => <p key={line}>{line}</p>)}</section> : null}
                {narrative.privacy ? <p className="text-xs text-slate-500">{narrative.privacy}</p> : null}
              </>}
  </div>;
}
