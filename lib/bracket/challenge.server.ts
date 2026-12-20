import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { AppUser } from "@/lib/auth";
import { getBracketChallengeAccess } from "@/lib/bracket/access";
import { effectiveBracketLockAt } from "@/lib/bracket/lifecycle";
import {
  bracketTopologyFromRows,
  type PersistedBracketGameRow,
} from "@/lib/bracket/persistence";

export type BracketChallengeGame = {
  id: number;
  gameKey: string;
  roundKey: string;
  roundOrder: number;
  gameOrder: number;
  regionKey: string | null;
  sourceATeamId: string | null;
  sourceAGameId: number | null;
  sourceASeed: number | null;
  sourceBTeamId: string | null;
  sourceBGameId: number | null;
  sourceBSeed: number | null;
  providerEventId: string | null;
  scheduledAt: string | null;
  updatedAt?: string | null;
  lockAt: string | null;
  status: string;
  winnerTeamId: string | null;
  metadata: Record<string, unknown>;
};

export type BracketChallengeTeam = {
  seed: number;
  providerTeamId: string;
  displayName: string;
  abbreviation: string | null;
  logoUrl: string | null;
};

export type BracketChallengeDetail = {
  group: {
    id: string;
    name: string;
    slug: string;
  };
  league: {
    id: string;
    name: string;
    slug: string;
  };
  canAdministerGroup: boolean;
  canManageCompetitionField: boolean;
  isTestCompetition: boolean;
  isStagedOfficialCfp: boolean;
  contest: {
    id: string;
    status: string;
    lockAt: string | null;
    configuredLockAt: string | null;
    maxBracketsPerEntrant: number;
    managedEntrantsAllowed: boolean;
    rulesVersion: number;
    rulesSnapshot: Record<string, unknown>;
  };
  competition: {
    id: number;
    sportKey: string;
    formatKey: string;
    season: number;
    name: string;
    status: string;
    startsAt: string | null;
    endsAt: string | null;
    topologyVersion: number;
  };
  games: BracketChallengeGame[];
  teams: BracketChallengeTeam[];
};

type ContestRow = {
  id: string;
  league_id: string;
  competition_id: number;
  status: string;
  lock_at: string | null;
  max_brackets_per_entrant: number;
  managed_entrants_allowed: boolean;
  rules_version: number;
  rules_snapshot: Record<string, unknown> | null;
};

type CompetitionRow = {
  id: number;
  sport_key: string;
  format_key: string;
  season: number;
  name: string;
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  topology_version: number;
  instance_key: string;
  metadata: { fieldStatus?: string } | null;
};

type GameRow = PersistedBracketGameRow & {
  region_key: string | null;
  source_a_seed: number | null;
  source_b_seed: number | null;
  provider_event_id: string | null;
  scheduled_at: string | null;
  updated_at?: string | null;
  lock_at: string | null;
  status: string;
  winner_team_id: string | null;
  metadata: Record<string, unknown>;
};

export async function getBracketChallengeDetail(
  user: AppUser,
  contestId: string,
): Promise<BracketChallengeDetail | null> {
  const access = await getBracketChallengeAccess(user);

  if (!access) return null;

  const contestResult = await supabaseAdmin
    .from("bracket_contests")
    .select(
      "id, league_id, competition_id, status, lock_at, max_brackets_per_entrant, managed_entrants_allowed, rules_version, rules_snapshot",
    )
    .eq("id", contestId)
    .eq("league_id", access.league.id)
    .maybeSingle();

  if (contestResult.error) {
    throw new Error(
      `Failed to load Bracket Challenge contest: ${contestResult.error.message}`,
    );
  }

  const contest =
    contestResult.data as ContestRow | null;

  if (!contest) return null;

  const [competitionResult, gamesResult, teamsResult] =
    await Promise.all([
      supabaseAdmin
        .from("bracket_competitions")
        .select(
          "id, sport_key, format_key, season, name, status, starts_at, ends_at, topology_version, instance_key, metadata",
        )
        .eq("id", contest.competition_id)
        .maybeSingle(),

      supabaseAdmin
        .from("bracket_games")
        .select(
          "id, game_key, round_key, round_order, game_order, region_key, source_a_team_id, source_a_game_id, source_a_seed, source_b_team_id, source_b_game_id, source_b_seed, provider_event_id, scheduled_at, lock_at, status, winner_team_id, metadata, updated_at",
        )
        .eq("competition_id", contest.competition_id)
        .order("round_order", { ascending: true })
        .order("game_order", { ascending: true }),

      supabaseAdmin
        .from("bracket_competition_teams")
        .select(
          "seed, provider_team_id, display_name, abbreviation, logo_url",
        )
        .eq("competition_id", contest.competition_id)
        .order("seed", { ascending: true }),
    ]);

  if (competitionResult.error) {
    throw new Error(
      `Failed to load bracket competition: ${competitionResult.error.message}`,
    );
  }

  if (gamesResult.error) {
    throw new Error(
      `Failed to load bracket topology: ${gamesResult.error.message}`,
    );
  }

  if (teamsResult.error) {
    throw new Error(
      `Failed to load bracket field: ${teamsResult.error.message}`,
    );
  }

  const competition =
    competitionResult.data as CompetitionRow | null;

  if (!competition) return null;
  const isTestCompetition = competition.instance_key?.startsWith("test-") ?? false;
  if ((competition.instance_key === "official" || isTestCompetition) &&
      (competition.status === "setup" || contest.status === "setup") &&
      !access.context.canAdministerGroup) return null;

  const rows =
    (gamesResult.data ?? []) as GameRow[];

  // Validate the persisted graph before exposing it to the UI.
  // If the DB topology is malformed, fail loudly rather than
  // rendering a misleading bracket.
  if (!(isTestCompetition || competition.instance_key === "official") || competition.status !== "setup" || (teamsResult.data ?? []).length === 12) {
    bracketTopologyFromRows(rows);
  }

  return {
    group: {
      id: access.context.group.id,
      name: access.context.group.name,
      slug: access.context.group.slug,
    },
    league: {
      id: access.league.id,
      name: access.league.name,
      slug: access.league.slug,
    },
    canAdministerGroup:
      access.context.canAdministerGroup,
    isTestCompetition,
    isStagedOfficialCfp: competition.instance_key === "official" && competition.format_key === "cfp" && competition.season === 2026 && competition.status === "setup",
    canManageCompetitionField:
      user.systemRole === "super_admin",
    contest: {
      id: contest.id,
      status: contest.status,
      configuredLockAt: contest.lock_at,
      lockAt: effectiveBracketLockAt(contest.lock_at, rows.map((game) => ({ scheduledAt: game.scheduled_at, status: game.status }))),
      maxBracketsPerEntrant:
        contest.max_brackets_per_entrant,
      managedEntrantsAllowed:
        contest.managed_entrants_allowed,
      rulesVersion: contest.rules_version,
      rulesSnapshot:
        contest.rules_snapshot ?? {},
    },
    competition: {
      id: competition.id,
      sportKey: competition.sport_key,
      formatKey: competition.format_key,
      season: competition.season,
      name: competition.metadata?.fieldStatus === "placeholder" ? competition.name + " (Test bracket)" : competition.name,
      status: competition.status,
      startsAt: competition.starts_at,
      endsAt: competition.ends_at,
      topologyVersion:
        competition.topology_version,
    },
    teams: (teamsResult.data ?? []).map((team) => ({
      seed: Number(team.seed),
      providerTeamId: String(team.provider_team_id),
      displayName: String(team.display_name),
      abbreviation: team.abbreviation ?? null,
      logoUrl: team.logo_url ?? null,
    })),
    games: rows.map((game) => ({
      id: Number(game.id),
      gameKey: game.game_key,
      roundKey: game.round_key,
      roundOrder: game.round_order,
      gameOrder: game.game_order,
      regionKey: game.region_key,
      sourceATeamId: game.source_a_team_id,
      sourceAGameId:
        game.source_a_game_id === null
          ? null
          : Number(game.source_a_game_id),
      sourceASeed: game.source_a_seed,
      sourceBTeamId: game.source_b_team_id,
      sourceBGameId:
        game.source_b_game_id === null
          ? null
          : Number(game.source_b_game_id),
      sourceBSeed: game.source_b_seed,
      providerEventId:
        game.provider_event_id,
      scheduledAt: game.scheduled_at,
      updatedAt: game.updated_at,
      lockAt: game.lock_at,
      status: game.status,
      winnerTeamId:
        game.winner_team_id,
      metadata: game.metadata ?? {},
    })),
  };
}
