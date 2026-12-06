export type DiscoveryEvent = {
  id: string;
  title: string;
  kickoff: string;
  teamIds: string[];
  notes: string[];
  venue?: string;
  timeConfirmed?: boolean;
};

export type DiscoverySlot = {
  key: string;
  kickoff: string | null;
  site: string;
  teamIds: string[];
  eventId: string | null;
};

type Candidate = { eventId: string; evidence: string[]; strong: boolean; score: number };

export type EventDiscovery = {
  events: DiscoveryEvent[];
  matches: Record<string, { status: "confident" | "review" | "unavailable"; candidates: Candidate[] }>;
};

const minute = 60_000;

function normalized(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function siteMatches(site: string, label: string) {
  const name = normalized(site);
  return name.length >= 5 && ` ${normalized(label)} `.includes(` ${name} `);
}

export function matchBracketEvents(slots: DiscoverySlot[], events: DiscoveryEvent[]): EventDiscovery {
  const matches: EventDiscovery["matches"] = {};
  for (const slot of slots) {
    const candidates: Candidate[] = [];
    for (const event of events) {
      if (slots.some((other) => other.key !== slot.key && other.eventId === event.id)) continue;
      const knownTeams = slot.teamIds.filter((id) => event.teamIds.includes(id)).length;
      if (event.teamIds.length === 2 && knownTeams < slot.teamIds.length) continue;
      const minutes = Math.abs(Date.parse(slot.kickoff ?? "") - Date.parse(event.kickoff)) / minute;
      const close = minutes <= 30;
      const near = minutes <= 120;
      const site = [event.title, ...event.notes].some((label) => siteMatches(slot.site, label));
      if (!near && !(minutes <= 36 * 60 && (site || knownTeams === 2))) continue;
      candidates.push({
        eventId: event.id,
        score: 8 * knownTeams + (site ? 8 : 0) + (close ? 4 : near ? 2 : 0),
        strong: close && (knownTeams === 2 || site),
        evidence: [
          ...(knownTeams === 2 ? ["Both teams match"] : knownTeams === 1 ? ["Known team matches"] : []),
          ...(site ? ["Bowl or host matches"] : []),
          ...(minutes === 0 ? ["Kickoff matches"] : close ? ["Kickoff within 30 minutes"] : near ? ["Kickoff within 2 hours"] : ["Different kickoff"]),
        ],
      });
    }
    candidates.sort((a, b) => b.score - a.score || a.eventId.localeCompare(b.eventId));
    const [first, second] = candidates;
    matches[slot.key] = {
      status: !first ? "unavailable" : first.strong && (!second || first.score - second.score >= 4) ? "confident" : "review",
      candidates,
    };
  }
  for (const slot of slots) {
    const match = matches[slot.key];
    if (match.status === "confident" && slots.some((other) =>
      other.key !== slot.key && matches[other.key].candidates[0]?.eventId === match.candidates[0].eventId)) {
      match.status = "review";
    }
  }
  return { events, matches };
}
