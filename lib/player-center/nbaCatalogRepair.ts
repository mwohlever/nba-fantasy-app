/** Offline review only. No database client, executor, UI or runtime identity fallback. */
import { reviewNbaIdentityGaps, normalizeIdentityName, normalizeIdentityTeam,
  type LocalNbaIdentity, type NativeNbaIdentity, type EspnRosterIdentity, type StoredNbaIdentity } from "./nbaIdentity";
import { fantasyPointsFromStats } from "./comparison";
import type { SeasonFacts } from "./types";

export type RepairNative = NativeNbaIdentity & {
  position: string; dateOfBirth: string | null; rosterSource: string | null;
  firstSeason: number; draftYear: number | null;
};
export type RepairSnapshot = {
  version: 1; season: string; fetchedAt: string; nativeSource: string;
  players: (LocalNbaIdentity & { position_group: string })[];
  stored: (StoredNbaIdentity & { provider: string })[];
  native: RepairNative[];
  espn: (EspnRosterIdentity & { dateOfBirth: string | null })[];
  seasonFacts: SeasonFacts[];
  completeness: { nbaTeams: number; espnTeams: number; databaseReadsComplete: boolean; bulkComplete: boolean };
};
const requireThat = (ok: unknown, message: string): void => { if (!ok) throw new Error(message); };
const unique = <T,>(rows: T[], key: (row: T) => unknown, label: string) => {
  const keys = rows.map(key); requireThat(new Set(keys).size === keys.length, `Conflicting ${label}`);
};
export function nbaCatalogPosition(position: string): "G" | "F/C" | null {
  // Preserve current canonical buckets. Mixed guard/forward positions need review.
  if (/^(PG|SG|G)(-(PG|SG|G))*$/.test(position)) return "G";
  if (/^(SF|PF|F|C)(-(SF|PF|F|C))*$/.test(position)) return "F/C";
  return null;
}
function birthDate(value: string | null) {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value ? value : null;
}

export function prepareNbaCatalogRepair(snapshot: RepairSnapshot) {
  const s = snapshot, start = Number(s.season.slice(0, 4)), end = start + 1;
  requireThat(s.version === 1 && /^20\d{2}-\d{2}$/.test(s.season) && s.season === `${start}-${String(end).slice(-2)}`, "Invalid NBA season");
  requireThat(Number.isFinite(Date.parse(s.fetchedAt)), "Invalid snapshot timestamp");
  requireThat(s.completeness.nbaTeams === 30 && s.completeness.espnTeams === 30 && s.completeness.databaseReadsComplete && s.completeness.bulkComplete, "Incomplete source snapshot");
  requireThat(s.nativeSource === `https://stats.nba.com/stats/playerindex?Historical=1&LeagueID=00&Season=${s.season}`, "Invalid official NBA source");
  requireThat(s.players.length > 0 && s.native.length > 0 && s.espn.length > 0, "Empty identity sources");
  unique(s.players, r => r.id, "canonical IDs");
  unique(s.players.filter(r => r.nba_player_id !== null), r => r.nba_player_id, "canonical NBA IDs");
  unique(s.native, r => r.nbaPlayerId, "native NBA IDs");
  unique(s.espn, r => r.espnPlayerId, "ESPN roster IDs");
  unique(s.stored, r => `${r.provider}:${r.provider_player_id}`, "stored provider IDs");
  requireThat(s.stored.every(r => r.provider === "espn"), "Unexpected provider in NBA snapshot");
  unique(s.stored.filter(r => r.player_id !== null && r.resolution_status === "resolved"), r => r.player_id, "resolved canonical claims");
  requireThat(s.players.every(r => Number.isSafeInteger(r.id) && r.id > 0 && (r.nba_player_id === null || Number.isSafeInteger(r.nba_player_id) && r.nba_player_id > 0)), "Invalid canonical identity");
  requireThat(s.native.every(r => Number.isSafeInteger(r.nbaPlayerId) && r.nbaPlayerId > 0), "Invalid native identity");
  requireThat(s.espn.every(r => /^[1-9]\d*$/.test(r.espnPlayerId) && /^https:\/\/site\.api\.espn\.com\/apis\/site\/v2\/sports\/basketball\/nba\/teams\/\d+\/roster$/.test(r.source)), "Invalid ESPN identity/source");
  unique(s.seasonFacts, r => r.providerPlayerId, "season fact IDs");
  requireThat(s.seasonFacts.every(r => r.sport === "nba" && r.season === end && r.phase === "regular"), "Season facts scope mismatch");
  const facts = new Map(s.seasonFacts.map(r => [r.providerPlayerId, r]));
  const verified = (id: string) => { const f = facts.get(id); return !!f && f.gamesPlayed !== null && f.gamesPlayed > 0 && fantasyPointsFromStats(f.stats, "G", { sport: "nba", settings: null, basis: "legacy_defaults" }) !== null; };
  const deferred: { nbaId: number | null; localId: number | null; name: string; reason: string }[] = [];
  // Review metadata only: never rewrite an existing mapping or store a provider DOB as fact.
  const birthDateDiscrepancies = s.native.filter(n => n.rostered).flatMap(n => {
    const matches = s.espn.filter(e => normalizeIdentityName(e.name) === normalizeIdentityName(n.name)
      && normalizeIdentityTeam(e.team) === normalizeIdentityTeam(n.team));
    if (matches.length !== 1) return [];
    const e = matches[0], nd = birthDate(n.dateOfBirth), ed = birthDate(e.dateOfBirth);
    if (!nd || !ed || nd === ed) return [];
    return [{ nbaPlayerId: n.nbaPlayerId, espnPlayerId: e.espnPlayerId, name: n.name,
      canonicalDateOfBirth: nd, espnDateOfBirth: ed, policy: "official_nba_roster_precedence",
      sources: [n.rosterSource, e.source], existingMappingPreserved: s.stored.some(c => c.provider_player_id === e.espnPlayerId && c.resolution_status === "resolved") }];
  });
  const inserts: { nba_player_id: number; name: string; team_abbreviation: string; position_group: "G" | "F/C"; is_active: true }[] = [];
  const mappings: { target: { localId: number | null; nbaPlayerId: number }; provider: "espn"; provider_player_id: string; provider_name: string; resolution_status: "resolved"; resolution_method: "reviewed_provider_evidence"; is_locked: true; evidence: string; sources: string[]; dateOfBirth: string; verifiedSeasonFacts: boolean; needsApproval: true }[] = [];
  const virtual = s.native.filter(n => n.rostered && !s.players.some(p => p.nba_player_id === n.nbaPlayerId)).map(n => ({ id: -n.nbaPlayerId, name: n.name, nba_player_id: n.nbaPlayerId, team_abbreviation: n.team, is_active: true }));
  const rows = reviewNbaIdentityGaps({ players: [...s.players, ...virtual], native: s.native, espn: s.espn, stored: s.stored, nativeSource: s.nativeSource });
  for (const row of rows) {
    if (row.category === "already_resolved") continue;
    if (!row.candidate) {
      // No guesses or suffix stripping. An authoritative contradiction blocks the run.
      requireThat(!["identity_conflict", "current_provider_teams_disagree", "provider_id_already_claimed", "ambiguous_espn_candidate"].includes(row.category), `Identity conflict: ${row.name}: ${row.category}`);
      deferred.push({ nbaId: row.nbaPlayerId, localId: row.playerId > 0 ? row.playerId : null, name: row.name, reason: row.category }); continue;
    }
    const n = s.native.find(n => n.nbaPlayerId === row.nbaPlayerId)!;
    const e = s.espn.find(e => e.espnPlayerId === row.candidate!.providerPlayerId)!;
    requireThat(s.native.filter(other => other.rostered && normalizeIdentityName(other.name) === normalizeIdentityName(n.name)).length === 1, `Ambiguous native name: ${n.name}`);
    requireThat(!s.stored.some(claim => claim.player_id === row.playerId), `Existing non-resolved claim: ${n.name}`);
    const nd = birthDate(n.dateOfBirth), ed = birthDate(e.dateOfBirth);
    if (!nd || !ed || !n.rosterSource) { deferred.push({ nbaId: n.nbaPlayerId, localId: row.playerId > 0 ? row.playerId : null, name: n.name, reason: "missing_birth_date_corroboration" }); continue; }
    requireThat(n.rosterSource.startsWith("https://stats.nba.com/stats/commonteamroster?"), "Invalid NBA roster source");
    const isNew = row.playerId < 0, position = nbaCatalogPosition(n.position);
    if (isNew && !position) { deferred.push({ nbaId: n.nbaPlayerId, localId: null, name: n.name, reason: `position_requires_review:${n.position}` }); continue; }
    if (isNew) inserts.push({ nba_player_id: n.nbaPlayerId, name: n.name, team_abbreviation: normalizeIdentityTeam(n.team), position_group: position!, is_active: true });
    mappings.push({ target: { localId: isNew ? null : row.playerId, nbaPlayerId: n.nbaPlayerId }, provider: "espn", provider_player_id: e.espnPlayerId, provider_name: e.name, resolution_status: "resolved", resolution_method: "reviewed_provider_evidence", is_locked: true,
      evidence: `Review only ${s.fetchedAt}: official NBA ID ${n.nbaPlayerId}; unique current NBA/ESPN names and team ${normalizeIdentityTeam(n.team)}; official NBA birth date ${nd}${nd === ed ? " matches ESPN" : ` takes precedence over ESPN ${ed} under the approved NBA DOB policy`}. Approval required.`,
      sources: [s.nativeSource, n.rosterSource, e.source], dateOfBirth: nd, verifiedSeasonFacts: verified(e.espnPlayerId), needsApproval: true });
  }
  const inactive = s.players.filter(p => !p.is_active && s.native.some(n => n.nbaPlayerId === p.nba_player_id && n.rostered));
  for (const p of inactive) deferred.push({ nbaId: p.nba_player_id, localId: p.id, name: p.name, reason: "existing_inactive_catalog_row_preserved" });
  // Existing claims remain byte-for-byte unchanged. Identity contradictions remain fatal;
  // DOB discrepancies alone follow the explicitly approved official NBA precedence policy.
  for (const claim of s.stored.filter(r => r.resolution_status === "resolved")) {
    const p = s.players.find(p => p.id === claim.player_id);
    requireThat(p && p.nba_player_id !== null, "Orphaned existing provider claim");
    const n = s.native.find(n => n.nbaPlayerId === p!.nba_player_id), e = s.espn.find(e => e.espnPlayerId === claim.provider_player_id);
    if (n?.rostered && e) {
      requireThat(normalizeIdentityName(n.name) === normalizeIdentityName(e.name), `Existing provider identity contradiction: ${p!.name}`);
      requireThat(normalizeIdentityTeam(n.team) === normalizeIdentityTeam(e.team), `Existing provider team contradiction: ${p!.name}`);
    }
  }
  unique(mappings, r => r.provider_player_id, "proposed provider claims");
  const active = s.players.filter(p => p.is_active), before = active.filter(p => s.stored.some(c => c.player_id === p.id && c.resolution_status === "resolved" && verified(c.provider_player_id))).length;
  const rookies = (id: number) => s.native.find(n => n.nbaPlayerId === id)!.firstSeason === start;
  return { version: 1, mode: "review-only", season: s.season, generatedAt: s.fetchedAt, applicationApproved: false,
    summary: { catalogInserts: inserts.length, catalogUpdates: 0, catalogUnchanged: s.players.length, mappingInserts: mappings.length, mappingUpdates: 0, mappingUnchanged: s.stored.length, existingPlayerMappingInserts: mappings.filter(m => m.target.localId !== null).length,
      rookieInserts: inserts.filter(p => rookies(p.nba_player_id)).length, returningPlayerInserts: inserts.filter(p => !rookies(p.nba_player_id)).length, inactiveRowsPreserved: inactive.length, deferred: deferred.length, conflicts: 0,
      verifiedBefore: before, activeCatalogBefore: active.length, verifiedAfterApproval: before + mappings.filter(m => m.verifiedSeasonFacts).length, activeCatalogAfterApproval: active.length + inserts.length, publishedStatRows: s.seasonFacts.length },
    catalogInserts: inserts, mappingInserts: mappings, deferred, birthDateDiscrepancies,
    unchanged: { players: s.players, providerIdentities: s.stored },
    applicationRequirements: ["Separate explicit approval of this manifest and its snapshot hash", "Fresh read-only baseline and provider revalidation; abort on drift or conflicts", "Guarded single transaction with existing-row locks and exact before/after assertions", "Insert catalog rows without assigning canonical IDs; resolve generated IDs by unique native NBA ID", "Never overwrite, reactivate, delete or upsert existing catalog/identity/history records", "Validate position and team payloads against actual slate eligibility consumers before application", "Recheck coverage and read-only Draft browsing after application; no Draft default changes in this repair"],
  };
}
