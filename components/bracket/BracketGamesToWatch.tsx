"use client";

import { useEffect, useState } from "react";
import { useGroupContext } from "@/components/providers/GroupProvider";
import type { ImplicationSubject } from "@/lib/bracket/gameImplications.server";
import { watchGameHref, type GamesToWatchResponse } from "@/lib/bracket/gamesToWatch";
import GamesToWatchPanel, { watchSubjectKey } from "./GamesToWatchPanel";

export default function BracketGamesToWatch({ contestId, groupId }: { contestId: string; groupId: string }) {
  const { groupContext, isSwitchingGroup } = useGroupContext();
  if (isSwitchingGroup || groupContext?.group.id !== groupId) return null;
  return <ContestGamesToWatch key={JSON.stringify([contestId, groupId, groupContext.membership?.id])} contestId={contestId} groupId={groupId} />;
}

function ContestGamesToWatch({ contestId, groupId }: { contestId: string; groupId: string }) {
  const [selection, setSelection] = useState<ImplicationSubject | null>(null);
  const selectionKey = selection ? watchSubjectKey(selection) : "";
  const [loaded, setLoaded] = useState<{ key: string; data: GamesToWatchResponse } | null>(null);
  const [error, setError] = useState("");
  const data = loaded?.key === selectionKey ? loaded.data : null;

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ watch: "1" });
    if (selection) {
      query.set("entrantId", selection.entrantId);
      query.set("bracketNumber", String(selection.bracketNumber));
    }
    let timer: ReturnType<typeof setTimeout>;
    let inFlight = false;
    async function load() {
      if (document.hidden || inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      let delay = 60_000;
      try {
        const response = await fetch(`/api/bracket-challenge/contests/${encodeURIComponent(contestId)}/implications?${query}`,
          { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 404 && selection) {
          setLoaded(null);
          setSelection(null);
          return;
        }
        if (!response.ok) throw new Error();
        const result: GamesToWatchResponse = await response.json();
        if (controller.signal.aborted) return;
        if (result.contestId !== contestId || result.groupId !== groupId ||
            selectionKey && (!result.subject || watchSubjectKey(result.subject) !== selectionKey)) throw new Error();
        setLoaded({ key: selectionKey, data: result });
        setError("");
        if (result.games.some((game) => game.status !== "scheduled")) delay = 20_000;
      } catch {
        if (!controller.signal.aborted) {
          setLoaded(null);
          setError("Games to Watch is temporarily unavailable.");
        }
      } finally {
        inFlight = false;
        if (!controller.signal.aborted) timer = setTimeout(() => { void load(); }, delay);
      }
    }
    const refreshVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", refreshVisible);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [contestId, groupId, selection, selectionKey]);

  const message = error || (!data ? "Loading recommendations…"
    : data.readiness === "snapshot_pending" ? "Recommendations will update when your bracket is locked."
      : !data.subject ? "Make picks in your bracket to see recommendations."
        : data.games.length ? "" : "No upcoming games stand out for this bracket right now.");
  return <GamesToWatchPanel games={data?.games ?? []} subjects={data?.subjects ?? loaded?.data.subjects ?? []}
    selected={data?.subject ?? selection} onSelect={setSelection}
    href={data?.subject ? (gameId) => watchGameHref(contestId, gameId, data.subject!) : undefined} message={message} />;
}
