import type { DiscoveryEvent } from "./eventDiscovery";
import type { NcaaEspnDirectoryTeam } from "../providers/ncaaTeams";

export type ImportTeam = {
  seed: number; providerTeamId: string; displayName: string; abbreviation: string | null; logoUrl: string | null;
};
export type ImportEvent = { id: string; label: string; site: string; kickoff: string | null };
export type ImportGame = { key: string; suggested: ImportEvent | null; candidates: ImportEvent[]; issue?: string };
export type TournamentImport = { teams: ImportTeam[]; games: ImportGame[]; issues: string[] };

type Slot = { key: string; round: string; seeds: number[]; site: string; eventId: string | null };
type PlayoffEvent = { round: string; event: DiscoveryEvent; site: string; label: string };
type SeedingsPayload = {
  rankings?: { id: string; type: string; season?: { year: number }; date?: string;
    ranks?: { current: number; team?: { id?: string } }[] }[];
};

export function readCfpSeedings(payload: SeedingsPayload, season: number, selectionDate: string, directory: NcaaEspnDirectoryTeam[]): ImportTeam[] {
  const seedings = payload.rankings?.filter((item) => item.id === "22" && item.type === "tournament" &&
    item.season?.year === season && (item.date ?? "").slice(0, 10) >= selectionDate) ?? [];
  const ranks = seedings.length === 1 ? seedings[0].ranks ?? [] : [];
  if (ranks.length !== 12 || new Set(ranks.map((rank) => rank.current)).size !== 12 ||
      ranks.some((rank) => !Number.isInteger(rank.current) || rank.current < 1 || rank.current > 12)) return [];
  const byId = new Map(directory.map((team) => [team.id, team]));
  if (new Set(ranks.map((rank) => rank.team?.id)).size !== 12) return [];
  return ranks.flatMap(({ current, team }) => {
    const match = byId.get(String(team?.id ?? ""));
    return match ? [{ seed: current, providerTeamId: match.id, displayName: match.displayName,
      abbreviation: match.abbreviation, logoUrl: match.logo }] : [];
  }).sort((a, b) => a.seed - b.seed);
}

function identifyCfpEvent(event: DiscoveryEvent): PlayoffEvent[] {
  for (const note of event.notes) {
    const bowl = note.match(/^College Football Playoff (Quarterfinal|Semifinal) at (?:the )?(.+)$/i);
    if (bowl) return [{ event, round: bowl[1].toLowerCase(), site: bowl[2], label: note }];
    if (/^College Football Playoff First Round Game$/i.test(note)) {
      return [{ event, round: "first_round", site: event.venue ?? "", label: `${note} · ${event.title}` }];
    }
    if (/^(?:College Football Playoff|CFP) National Championship\b/i.test(note)) {
      return [{ event, round: "championship", site: event.venue ?? "", label: note }];
    }
  }
  return [];
}

export function buildCfpImport(slots: Slot[], teams: ImportTeam[], savedSeeds: Map<number, string>, events: DiscoveryEvent[]): TournamentImport {
  const issues: string[] = [];
  if (teams.length !== 12) issues.push("ESPN has not provided a complete, verified set of 12 CFP seeds. Review the field manually or refresh later.");
  for (const team of teams) {
    const saved = savedSeeds.get(team.seed);
    if (saved && saved !== team.providerTeamId) issues.push(`Seed ${team.seed} differs from the saved field. The saved team is kept.`);
  }
  const seeds = new Map(teams.map((team) => [team.seed, team.providerTeamId]));
  for (const [seed, id] of savedSeeds) seeds.set(seed, id);

  const playoff = events.flatMap(identifyCfpEvent);
  const games = slots.map((slot): ImportGame => {
    const eligible = playoff.filter(({ event, round }) => round === slot.round
      && !slots.some((other) => other.key !== slot.key && other.eventId === event.id));
    const expected = slot.seeds.flatMap((seed) => seeds.get(seed) ?? []);
    const evidenced = eligible.filter(({ event, site }) => {
      if (slot.round === "championship") return true;
      // A saved event ID alone does not justify importing details for a different matchup.
      if (slot.round === "first_round") return expected.length === 2 && event.teamIds.length === 2 &&
        expected.every((id) => event.teamIds.includes(id));
      if (slot.round === "quarterfinal" && event.teamIds.length && expected.length === 1) {
        return event.teamIds.includes(expected[0]);
      }
      return Boolean(slot.site && site.toLowerCase().includes(slot.site.trim().toLowerCase()));
    });
    const option = ({ event, label, site }: PlayoffEvent): ImportEvent => ({
      id: event.id, label, site, kickoff: event.timeConfirmed ? event.kickoff : null,
    });
    const suggested = evidenced.length === 1 ? option(evidenced[0]) : null;
    if (suggested && slot.round === "first_round" && !suggested.site) {
      const host = teams.find((team) => team.seed === Math.min(...slot.seeds) &&
        team.providerTeamId === seeds.get(team.seed));
      if (host) suggested.site = host.displayName;
    }
    return { key: slot.key, suggested, candidates: eligible.map((entry) => entry.event.id === suggested?.id ? suggested : option(entry)),
      issue: suggested ? (suggested.kickoff ? undefined : "ESPN has not confirmed a kickoff time.")
        : evidenced.length > 1 ? "Multiple ESPN events match this path."
        : eligible.length ? "ESPN has events for this round but has not identified this bracket path."
        : "No available ESPN event for this round." };
  });

  const suggestedIds = games.flatMap((game) => game.suggested ? [game.suggested.id] : []);
  for (const game of games) {
    if (game.suggested && suggestedIds.filter((id) => id === game.suggested?.id).length > 1) {
      game.suggested = null;
      game.issue = "The same ESPN event matches more than one bracket path.";
    }
  }
  return { teams, games, issues };
}
