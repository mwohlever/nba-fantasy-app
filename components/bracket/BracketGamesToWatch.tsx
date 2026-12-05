"use client";

import { useEffect, useState } from "react";
import { useGroupContext } from "@/components/providers/GroupProvider";
import type { ImplicationSubject } from "@/lib/bracket/gameImplications.server";
import { watchGameHref, type GamesToWatchResponse } from "@/lib/bracket/gamesToWatch";
import GamesToWatchPanel, { watchSubjectKey } from "./GamesToWatchPanel";

type Selection = Pick<ImplicationSubject, "entrantId" | "bracketNumber">;

function savedSelection(key: string): Selection | null {
  try {
    const selection = JSON.parse(window.sessionStorage.getItem(key) ?? "null") as Selection | null;
    return selection && typeof selection.entrantId === "string" && Number.isSafeInteger(selection.bracketNumber) &&
      selection.bracketNumber > 0 ? selection : null;
  } catch {
    return null;
  }
}

export default function BracketGamesToWatch({ contestId, groupId, onSelect }: {
  contestId: string; groupId: string; onSelect?: (subject: ImplicationSubject) => void;
}) {
  const { groupContext, isSwitchingGroup } = useGroupContext();
  if (isSwitchingGroup || groupContext?.group.id !== groupId) return null;
  const storageKey = `bracket-watch:${JSON.stringify([contestId, groupId, groupContext.membership?.id])}`;
  return <ContestGamesToWatch key={storageKey} contestId={contestId} groupId={groupId} storageKey={storageKey} onSelect={onSelect} />;
}

function ContestGamesToWatch({ contestId, groupId, storageKey, onSelect }: {
  contestId: string; groupId: string; storageKey: string; onSelect?: (subject: ImplicationSubject) => void;
}) {
  const [selection, setSelection] = useState<Selection | null>(() => savedSelection(storageKey));
  const selectionKey = selection ? watchSubjectKey(selection) : "";
  const [loaded, setLoaded] = useState<{ key: string; data: GamesToWatchResponse } | null>(null);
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
          try { window.sessionStorage.removeItem(storageKey); } catch { /* Browser storage is optional. */ }
          setSelection(null);
          return;
        }
        if (!response.ok) throw new Error();
        const result: GamesToWatchResponse = await response.json();
        if (controller.signal.aborted) return;
        if (result.contestId !== contestId || result.groupId !== groupId ||
            selectionKey && (!result.subject || watchSubjectKey(result.subject) !== selectionKey)) throw new Error();
        setLoaded({ key: selectionKey, data: result });
        if (result.games.some((game) => game.status !== "scheduled")) delay = 20_000;
      } catch {
        if (!controller.signal.aborted) {
          setLoaded(null);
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
  }, [contestId, groupId, selection, selectionKey, storageKey]);

  // Retain the picker while a newly selected bracket is loading. A completed empty response hides the section.
  if (!data?.games.length && (data || !loaded?.data.games.length)) return null;
  const subjects = data?.subjects ?? loaded?.data.subjects ?? [];
  return <GamesToWatchPanel games={data?.games ?? []} subjects={subjects}
    selected={data?.subject ?? subjects.find((subject) => watchSubjectKey(subject) === selectionKey) ?? null}
    onSelect={(subject) => {
      const next = { entrantId: subject.entrantId, bracketNumber: subject.bracketNumber };
      setSelection(next);
      try { window.sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Browser storage is optional. */ }
      onSelect?.(subject);
    }}
    href={data?.subject ? (gameId) => watchGameHref(contestId, gameId, data.subject!) : undefined} />;
}
