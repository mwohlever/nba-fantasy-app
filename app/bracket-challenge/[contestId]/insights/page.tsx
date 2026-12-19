"use client";

import { Suspense, useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import AppNav from "@/components/AppNav";
import BracketInsightsView from "@/components/bracket/BracketInsightsView";
import { useGroupContext } from "@/components/providers/GroupProvider";
import { bracketLiveSearch } from "@/lib/bracket/liveState";
import { watchGameHref } from "@/lib/bracket/gamesToWatch";
import type { ImplicationSubject } from "@/lib/bracket/gameImplications.server";
import type { InsightsPerspective, InsightsResponse } from "@/lib/bracket/insightsOverview";

function InsightsPage() {
  const { contestId } = useParams<{ contestId: string }>();
  const { groupContext, isSwitchingGroup } = useGroupContext();
  return <main className="bracket-settings-page min-h-screen bg-slate-950 px-3 py-5 text-slate-100 sm:px-4 sm:py-6">
    <div className="mx-auto max-w-5xl space-y-6">
      <AppNav />
      <h1 className="text-2xl font-black">Insights</h1>
      {groupContext && !isSwitchingGroup ? <ContestInsights key={JSON.stringify([contestId, groupContext.group.id, groupContext.membership?.id])}
        contestId={contestId} groupId={groupContext.group.id} /> : <p className="text-sm text-slate-300">Waiting for the active Group…</p>}
    </div>
  </main>;
}

function ContestInsights({ contestId, groupId }: { contestId: string; groupId: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const perspective: InsightsPerspective = params.get("view") === "participant" || (params.get("view") !== "competition" && (params.has("entryId") || params.has("entrantId"))) ? "participant" : "competition";
  const query = new URLSearchParams({ overview: perspective });
  if (perspective === "participant") {
    if (params.has("entryId")) query.set("entryId", params.get("entryId")!);
    else if (params.has("entrantId")) {
      query.set("entrantId", params.get("entrantId")!);
      query.set("bracketNumber", params.get("bracket") ?? params.get("bracketNumber") ?? "1");
    }
  }
  const requestKey = query.toString();
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; result?: InsightsResponse; error?: string } | null>(null);
  const current = loaded?.key === requestKey ? loaded : null;

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let inFlight = false;
    async function load() {
      if (document.hidden || inFlight) return;
      clearTimeout(timer);
      inFlight = true;
      let delay = 60_000;
      try {
        const response = await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/implications?${requestKey}`,
          { cache: "no-store", signal: controller.signal });
        const result = await response.json() as InsightsResponse & { error?: string };
        if (response.status === 404 && perspective === "participant" && (params.has("entryId") || params.has("entrantId"))) {
          if (!controller.signal.aborted) router.replace(`/bracket-challenge/${encodeURIComponent(contestId)}/insights?${bracketLiveSearch(params.toString(), { subject: null })}`, { scroll: false });
          return;
        }
        if (!response.ok) throw new Error(result.error ?? "Unable to load Insights.");
        if (result.contestId !== contestId || result.groupId !== groupId) throw new Error("Switch to the Group that owns this contest.");
        if (!controller.signal.aborted) {
          setLoaded({ key: requestKey, result });
          if (perspective === "participant" && result.subject) {
            const canonical = bracketLiveSearch(params.toString(), { subject: result.subject });
            if (canonical !== params.toString()) router.replace(`/bracket-challenge/${encodeURIComponent(contestId)}/insights?${canonical}`, { scroll: false });
          }
        }
        if (result.poolState === "freezing" || result.participant?.guide.some((game) => game.status === "in_progress")) delay = 15_000;
      } catch (reason) {
        if (!controller.signal.aborted) setLoaded({ key: requestKey, error: reason instanceof Error ? reason.message : "Unable to load Insights." });
      } finally {
        inFlight = false;
        if (!controller.signal.aborted) timer = setTimeout(() => void load(), delay);
      }
    }
    const refresh = () => { if (!document.hidden) void load(); };
    void load();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [contestId, groupId, requestKey, retry, params, perspective, router]);

  function navigate(view: InsightsPerspective, subject?: ImplicationSubject | null) {
    const next = new URLSearchParams(params.toString());
    next.set("view", view);
    if (subject !== undefined) {
      for (const key of ["entryId", "entrantId", "bracket", "bracketNumber"]) next.delete(key);
      if (subject?.entryId != null && subject.snapshotStatus !== "draft") next.set("entryId", String(subject.entryId));
      else if (subject) {
        next.set("entrantId", subject.entrantId);
        next.set("bracket", String(subject.bracketNumber));
      }
    }
    router.replace(`/bracket-challenge/${encodeURIComponent(contestId)}/insights?${next}`, { scroll: false });
  }

  return <>
    {current?.error && perspective === "participant" && (params.has("entryId") || params.has("entrantId")) &&
      <button type="button" className="min-h-11 text-sm font-semibold text-sky-300" onClick={() => navigate("participant", null)}>Choose another bracket</button>}
    <BracketInsightsView perspective={perspective} data={current?.result ?? null} busy={!current} error={current?.error}
    onRetry={() => setRetry((value) => value + 1)} onPerspective={navigate} onSelect={(subject) => navigate("participant", subject)}
    href={(gameId) => current?.result?.subject ? watchGameHref(contestId, gameId, current.result.subject)
      : `/bracket-challenge/${encodeURIComponent(contestId)}/live?${new URLSearchParams({ gameId, tab: "implications" })}`} />
  </>;
}

export default function Page() {
  return <Suspense fallback={null}><InsightsPage /></Suspense>;
}
