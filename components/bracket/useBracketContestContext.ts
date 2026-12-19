"use client";

import { useCallback, useEffect, useState } from "react";
import { useGroupContext } from "@/components/providers/GroupProvider";
import { resolveBracketContest } from "@/lib/bracket/navigation";
import type { BracketCompetitionBrowserItem } from "@/lib/bracket/competitions.server";

type BrowserResponse = {
  group: { id: string; name: string; slug: string };
  league: { id: string };
  canAdministerGroup?: boolean;
  competitions: BracketCompetitionBrowserItem[];
  error?: string;
};

function readHistory(key: string): string[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** A membership identifies a user in a Group. The server validates that scope
 * on every load before any remembered contest can become a navigation target. */
export function useBracketContestContext(enabled: boolean, explicitId: string | null) {
  const { groupContext, isLoading, isSwitchingGroup } = useGroupContext();
  const league = groupContext?.leagues?.find((item) => item.sportKey === "bracket_challenge" && item.isEnabled);
  const groupId = groupContext?.group.id;
  const membershipId = groupContext?.membership?.id;
  const scope = enabled && !isSwitchingGroup && groupId && membershipId && league
    ? JSON.stringify([groupId, membershipId, league.id]) : null;
  const [loaded, setLoaded] = useState<{ scope: string; data?: BrowserResponse; error?: string } | null>(null);
  const [history, setHistory] = useState<{ scope: string; ids: string[] } | null>(null);
  const key = scope ? "bracket-contest-history:" + scope : null;
  useEffect(() => {
    if (!scope || !key) return;
    const controller = new AbortController();
    void fetch("/api/bracket-challenge/competitions", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data: BrowserResponse = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Unable to load Bracket Challenge.");
        if (data.group?.id !== groupId || data.league?.id !== league?.id) throw new Error("Group context changed.");
        if (controller.signal.aborted) return;
        const previous = readHistory(key);
        const ids = explicitId && data.competitions.some((item) => item.contest?.contestId === explicitId)
          ? [explicitId, ...previous.filter((id) => id !== explicitId)].slice(0, 50) : previous;
        try { window.localStorage.setItem(key, JSON.stringify(ids)); } catch { /* Storage is optional. */ }
        setHistory({ scope, ids });
        setLoaded({ scope, data });
      }).catch((reason: unknown) => {
        if (!controller.signal.aborted) { setHistory({ scope, ids: readHistory(key) }); setLoaded({ scope, error: reason instanceof Error ? reason.message : "Unable to load Bracket Challenge." }); }
      });
    return () => controller.abort();
  }, [scope, key, groupId, league?.id, explicitId]);

  const current = scope && loaded?.scope === scope ? loaded : null;
  const data = current?.data;
  const ids = scope && history?.scope === scope ? history.ids : [];
  const contestId = data && history?.scope === scope ? resolveBracketContest(data.competitions, ids, explicitId) : null;
  const rememberContest = useCallback((id: string) => {
    if (!scope || !key || !data || !data.competitions.some((item) => item.contest?.contestId === id)) return;
    const next = [id, ...readHistory(key).filter((previous) => previous !== id)].slice(0, 50);
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* Storage is optional. */ }
    setHistory({ scope, ids: next });
  }, [scope, key, data]);

  return {
    contestId, data, rememberContest, error: current?.error ?? "",
    loading: enabled && (isLoading || isSwitchingGroup || Boolean(scope && (!current || history?.scope !== scope))),
  };
}
