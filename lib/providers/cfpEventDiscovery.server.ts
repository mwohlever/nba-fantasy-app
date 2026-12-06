import type { DiscoveryEvent } from "@/lib/bracket/eventDiscovery";

export function cfpDiscoveryDateRange(kickoffs: (string | null)[]) {
  const dates = kickoffs.map((time) => Date.parse(time ?? "")).filter(Number.isFinite).sort((a, b) => a - b);
  if (!dates.length) return null;
  const day = 86_400_000;
  const first = dates[0], last = dates[dates.length - 1];
  if (last - first > 90 * day) throw new Error("The saved CFP dates span more than 90 days. Check the tournament schedule.");
  const format = (time: number) => new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
  return `${format(first - day)}-${format(last + day)}`;
}

type ScoreboardEvent = {
  id?: string;
  date?: string;
  name?: string;
  notes?: { headline?: string }[];
  competitions?: {
    date?: string;
    timeValid?: boolean;
    notes?: { headline?: string }[];
    venue?: { fullName?: string };
    competitors?: { team?: { id?: string; displayName?: string } }[];
  }[];
};

export function normalizeCfpDiscoveryEvents(events: ScoreboardEvent[]): DiscoveryEvent[] {
  const counts = new Map<string, number>();
  const normalized: DiscoveryEvent[] = [];
  for (const event of events) {
    const game = event.competitions?.[0];
    const id = String(event.id ?? "");
    const kickoff = event.date ?? game?.date ?? "";
    if (!/^\d+$/.test(id)) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (!Number.isFinite(Date.parse(kickoff))) continue;
    const teams = (game?.competitors ?? []).flatMap(({ team }) =>
      team?.id && /^[1-9]\d*$/.test(team.id) && team.displayName && !/^(tbd|tba|to be determined)$/i.test(team.displayName)
        ? [String(team.id)] : []);
    normalized.push({
      id, kickoff, venue: game?.venue?.fullName, timeConfirmed: game?.timeValid === true,
      title: event.name || game?.notes?.[0]?.headline || "Teams to be determined",
      teamIds: [...new Set(teams)],
      notes: [...(event.notes ?? []), ...(game?.notes ?? [])].flatMap(({ headline }) => headline ? [headline] : [])
        .concat(game?.venue?.fullName ?? []),
    });
  }
  return normalized.filter(({ id }) => counts.get(id) === 1).sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
}

export async function fetchCfpPostseasonDiscoveryEvents(season: number): Promise<DiscoveryEvent[]> {
  const params = new URLSearchParams({ dates: String(season), seasontype: "3", groups: "80", limit: "500" });
  const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?${params}`, {
    cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("ESPN games are temporarily unavailable.");
  const payload = await response.json();
  if (!Array.isArray(payload.events)) throw new Error("ESPN games are temporarily unavailable.");
  return normalizeCfpDiscoveryEvents(payload.events);
}

export async function fetchCfpDiscoveryEvents(dates: string, season: number) {
  const [first, last] = dates.split("-");
  return (await fetchCfpPostseasonDiscoveryEvents(season)).filter((event) => {
    const day = new Date(event.kickoff).toISOString().slice(0, 10).replaceAll("-", "");
    return day >= first && day <= last;
  });
}
