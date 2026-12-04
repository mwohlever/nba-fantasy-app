import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export async function GET() {
  const user = await getCurrentUser();
  if (user?.systemRole !== "super_admin") return NextResponse.json({ error: "Super-admin access required." }, { status: user ? 403 : 401 });
  const competition = await supabaseAdmin.from("bracket_competitions").select("id, status")
    .eq("format_key", "cfp").eq("season", 2026).eq("instance_key", "official").maybeSingle();
  if (competition.error) return NextResponse.json({ error: "Unable to load the official CFP tournament." }, { status: 500 });
  const headers = { "Cache-Control": "no-store" };
  if (!competition.data) return NextResponse.json({ competition: null }, { headers });
  const id = competition.data.id;
  const [games, seeded, contests] = await Promise.all([
    supabaseAdmin.from("bracket_games").select("id, game_key, round_key, source_a_seed, source_b_seed, source_a_game_id, source_b_game_id, scheduled_at, metadata, provider_event_id")
      .eq("competition_id", id).order("round_order").order("game_order"),
    supabaseAdmin.from("bracket_competition_teams").select("seed", { count: "exact", head: true }).eq("competition_id", id),
    supabaseAdmin.from("bracket_contests").select("id, league_id, status, lock_at").eq("competition_id", id),
  ]);
  if (games.error || seeded.error || contests.error) {
    return NextResponse.json({ error: "Unable to load the official CFP setup." }, { status: 500 });
  }
  const keys = new Map(games.data.map((game) => [game.id, game.game_key]));
  return NextResponse.json({
    competition: competition.data, seeded: seeded.count, contests: contests.data,
    games: games.data.map((game) => ({
      key: game.game_key, round: game.round_key,
      sources: [[game.source_a_seed, game.source_a_game_id], [game.source_b_seed, game.source_b_game_id]]
        .map(([seed, gameId]) => seed !== null ? "Seed " + seed : "Winner of " + keys.get(gameId)),
      kickoff: game.scheduled_at, site: game.metadata?.site ?? "", eventId: game.provider_event_id,
    })),
  }, { headers });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (user?.systemRole !== "super_admin") return NextResponse.json({ error: "Super-admin access required." }, { status: user ? 403 : 401 });
  const body = await request.json().catch(() => null);
  if (!["create", "schedule", "bindings", "contests", "publish"].includes(body?.action) ||
      (body.action === "publish" && body.confirmPublication !== true)) {
    return NextResponse.json({ error: "Choose a valid action and explicitly confirm publication." }, { status: 400 });
  }
  const result = await supabaseAdmin.rpc("manage_official_cfp_2026", {
    p_user_id: user.id, p_action: body.action, p_schedule: body.schedule ?? null,
  });
  if (result.error) return NextResponse.json({ error: result.error.message }, { status: 400 });
  return NextResponse.json({ competitionId: result.data });
}
