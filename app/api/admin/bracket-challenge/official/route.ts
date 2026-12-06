import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { syncClaimedBracketCompetition } from "@/lib/bracket/backgroundSync.server";
import { bracketLiveScoresMappingState } from "@/lib/bracket/liveScores.server";
import { fetchNcaaEspnTeamDirectory, fetchBracketPostseasonEvents, type NcaaEspnGame } from "@/lib/providers/ncaa";
import { bracketScoringPending } from "@/lib/bracket/resultReadiness";
import { matchBracketEvents, type DiscoveryEvent } from "@/lib/bracket/eventDiscovery";
import { cfpDiscoveryDateRange, fetchCfpDiscoveryEvents, fetchCfpPostseasonDiscoveryEvents } from "@/lib/providers/cfpEventDiscovery.server";
import { buildCfpImport, readCfpSeedings } from "@/lib/bracket/tournamentImport";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (user?.systemRole !== "super_admin") return NextResponse.json({ error: "Super-admin access required." }, { status: user ? 403 : 401 });
  const competition = await supabaseAdmin.from("bracket_competitions").select("id, status")
    .eq("format_key", "cfp").eq("season", 2026).eq("instance_key", "official").maybeSingle();
  if (competition.error) return NextResponse.json({ error: "Unable to load the official CFP tournament." }, { status: 500 });
  const headers = { "Cache-Control": "no-store" };
  if (!competition.data) return NextResponse.json({ competition: null }, { headers });
  const id = competition.data.id;
  const [games, seeded, contests] = await Promise.all([
    supabaseAdmin.from("bracket_games").select("id, game_key, round_key, source_a_seed, source_b_seed, source_a_team_id, source_b_team_id, source_a_game_id, source_b_game_id, scheduled_at, metadata, provider_event_id, status, winner_team_id, updated_at")
      .eq("competition_id", id).order("round_order").order("game_order"),
    supabaseAdmin.from("bracket_competition_teams").select("seed, provider_team_id, display_name").eq("competition_id", id),
    supabaseAdmin.from("bracket_contests").select("id, league_id, status, lock_at").eq("competition_id", id),
  ]);
  if (games.error || seeded.error || contests.error) {
    return NextResponse.json({ error: "Unable to load the official CFP setup." }, { status: 500 });
  }
  const gameById = new Map(games.data.map((game) => [game.id, game]));
  const teamsById = new Map(seeded.data.map((team) => [team.provider_team_id, team.display_name]));
  const participants = (game: typeof games.data[number]) => [
    game.source_a_team_id ?? gameById.get(game.source_a_game_id)?.winner_team_id ?? null,
    game.source_b_team_id ?? gameById.get(game.source_b_game_id)?.winner_team_id ?? null,
  ];
  if (new URL(request.url).searchParams.get("importBracket") === "1") {
    if (competition.data.status !== "setup") {
      return NextResponse.json({ error: "Official bracket import is available in Setup." }, { status: 409, headers });
    }
    try {
      const [directory, postseason, rankings] = await Promise.all([
        fetchNcaaEspnTeamDirectory(2026),
        fetchCfpPostseasonDiscoveryEvents(2026),
        fetch("https://site.api.espn.com/apis/site/v2/sports/football/college-football/rankings", {
          cache: "no-store", signal: AbortSignal.timeout(12_000),
        }).then((response) => response.ok ? response.json() : null).catch(() => null),
      ]);
      const teams = readCfpSeedings(rankings ?? {}, 2026, "2026-12-06", directory);
      return NextResponse.json(buildCfpImport(games.data.map((game) => ({
        key: game.game_key, round: game.round_key,
        seeds: [game.source_a_seed, game.source_b_seed].filter((seed): seed is number => seed != null),
        site: game.metadata?.site ?? "", eventId: game.provider_event_id,
      })), teams, new Map(seeded.data.map((team) => [team.seed, team.provider_team_id])), postseason), { headers });
    } catch {
      return NextResponse.json({ error: "ESPN bracket data is temporarily unavailable. Try again or continue with manual setup." }, { status: 502, headers });
    }
  }
  if (new URL(request.url).searchParams.get("discoverBindings") === "1") {
    let dates;
    try {
      dates = cfpDiscoveryDateRange(games.data.map((game) => game.scheduled_at));
    } catch (error) {
      return NextResponse.json({ error: (error as Error).message }, { status: 400, headers });
    }
    if (!dates) return NextResponse.json({ error: "Save the tournament kickoffs before finding ESPN games." }, { status: 400, headers });
    try {
      const events = await fetchCfpDiscoveryEvents(dates, 2026);
      return NextResponse.json(matchBracketEvents(games.data.map((game) => ({
        key: game.game_key, kickoff: game.scheduled_at, site: game.metadata?.site ?? "",
        eventId: game.provider_event_id, teamIds: participants(game).filter((id): id is string => Boolean(id)),
      })), events), { headers });
    } catch {
      return NextResponse.json({ error: "ESPN games are temporarily unavailable. Try again or enter the event ID manually." }, { status: 502, headers });
    }
  }
  const verify = new URL(request.url).searchParams.get("verifyBindings") === "1";
  let events: NcaaEspnGame[] | null = null;
  if (verify && games.data.some((game) => game.provider_event_id)) {
    try {
      events = await fetchBracketPostseasonEvents({ sportKey: "college_football", formatKey: "cfp", season: 2026 });
    } catch {
      // Keep the stored bindings visible when ESPN is unavailable.
    }
  }
  let placeholders: DiscoveryEvent[] = [];
  if (verify && games.data.some((game) => game.provider_event_id &&
      !events?.some((event) => event.espnEventId === game.provider_event_id))) {
    try {
      const dates = cfpDiscoveryDateRange(games.data.map((game) => game.scheduled_at));
      if (dates) {
        placeholders = await fetchCfpDiscoveryEvents(dates, 2026);
        events ??= [];
      }
    } catch {
      // The saved ID and the season-feed validation are still available.
    }
  }
  return NextResponse.json({
    competition: competition.data, seeded: seeded.data.length, contests: contests.data,
    games: games.data.map((game) => {
      const participantIds = participants(game);
      const matches = events?.filter((event) => event.espnEventId === game.provider_event_id) ?? [];
      const event = matches.length === 1 ? matches[0] : undefined;
      const placeholder = !matches.length ? placeholders.find(({ id }) => id === game.provider_event_id) : undefined;
      const expected = participantIds.filter((id): id is string => Boolean(id));
      const known = expected.filter((id) => placeholder?.teamIds.includes(id)).length;
      const fallbackStatus = placeholder && (placeholder.teamIds.length === 2 && known < expected.length ? "identity_mismatch"
        : known === 2 ? "valid" : known === 1 ? "partially_valid" : "bound_unresolved");
      const kickoff = event?.kickoffAt ?? placeholder?.kickoff;
      const binding = verify ? {
        status: matches.length > 1 ? "duplicate" : fallbackStatus || bracketLiveScoresMappingState({
          providerAvailable: events !== null, providerEventId: game.provider_event_id,
          providerGame: event, expectedTeamIds: participantIds,
        }),
        kickoffMismatch: Boolean(kickoff && game.scheduled_at && Date.parse(game.scheduled_at) !== Date.parse(kickoff)),
        ...(event ? { kickoff: event.kickoffAt, matchup: `${event.awayTeam.displayName} vs. ${event.homeTeam.displayName}` } : placeholder ? { kickoff, matchup: placeholder.title } : {}),
      } : null;
      const stored = game.metadata?.bracket_official_result;
      return {
        key: game.game_key, round: game.round_key,
        sources: [[game.source_a_seed, game.source_a_game_id], [game.source_b_seed, game.source_b_game_id]]
          .map(([seed, gameId]) => seed !== null ? "Seed " + seed : "Winner of " + gameById.get(gameId)?.game_key),
        kickoff: game.scheduled_at, site: game.metadata?.site ?? "", eventId: game.provider_event_id, binding,
        startedOrRecorded: game.status !== "scheduled" || Boolean(game.winner_team_id || stored),
        bindingEditable: game.status === "scheduled" && !game.winner_team_id && !stored &&
          Date.parse(game.scheduled_at ?? "") > Date.now(),
        result: game.status === "final" && game.winner_team_id && game.provider_event_id && participantIds.every(Boolean) ? {
          winner: game.winner_team_id, updatedAt: game.updated_at,
          teams: participantIds.map((id) => ({ id: id!, name: teamsById.get(id!) ?? id! })),
          homeTeamId: participantIds.includes(stored?.home_team_id) ? stored.home_team_id : participantIds[1],
          homeScore: stored?.home_score ?? null, awayScore: stored?.away_score ?? null,
          updating: bracketScoringPending(game.status, game.winner_team_id, game.metadata),
        } : null,
      };
    }),
  }, { headers });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (user?.systemRole !== "super_admin") return NextResponse.json({ error: "Super-admin access required." }, { status: user ? 403 : 401 });
  const body = await request.json().catch(() => null);
  if (body?.action === "correctResult") {
    const { gameKey, updatedAt, homeTeamId, homeScore, awayScore, confirmCorrection, confirmWinnerChange } = body;
    if (confirmCorrection !== true || typeof gameKey !== "string" || typeof homeTeamId !== "string" ||
        typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt)) ||
        ![homeScore, awayScore].every((score) => Number.isSafeInteger(score) && score >= 0 && score <= 999) || homeScore === awayScore) {
      return NextResponse.json({ error: "Verify both final scores and confirm the correction." }, { status: 400 });
    }
    const result = await supabaseAdmin.rpc("correct_official_cfp_result", {
      p_user_id: user.id, p_game_key: gameKey, p_expected_updated_at: updatedAt, p_home_team_id: homeTeamId,
      p_home_score: homeScore, p_away_score: awayScore, p_confirm_winner_change: confirmWinnerChange === true,
    });
    if (result.error) return NextResponse.json({ error: result.error.message }, { status: 400 });
    // The correction is already committed. A failed or busy immediate retry
    // leaves the scoring marker pending for the scheduled worker.
    const sync = await syncClaimedBracketCompetition(Number(result.data), true, true).catch(() => null);
    return NextResponse.json({ competitionId: result.data, scoringPending: sync?.state !== "succeeded" });
  }
  if (body?.action === "bindings" || body?.action === "schedule") {
    const result = await supabaseAdmin.rpc("update_official_cfp_bindings", {
      p_user_id: user.id, p_changes: body.schedule ?? null, p_setup: body.action === "schedule",
    });
    if (result.error) return NextResponse.json({ error: result.error.message }, { status: 400 });
    return NextResponse.json({ competitionId: result.data });
  }
  if (!["create", "contests", "publish"].includes(body?.action) ||
      (body.action === "publish" && body.confirmPublication !== true)) {
    return NextResponse.json({ error: "Choose a valid action and explicitly confirm publication." }, { status: 400 });
  }
  const result = await supabaseAdmin.rpc("manage_official_cfp_2026", {
    p_user_id: user.id, p_action: body.action, p_schedule: body.schedule ?? null,
  });
  if (result.error) return NextResponse.json({ error: result.error.message }, { status: 400 });
  return NextResponse.json({ competitionId: result.data });
}
