import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getBracketChallengeAccess } from "@/lib/bracket/access";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

async function commissioner() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: "Login required." }, { status: 401 }) };
  const access = await getBracketChallengeAccess(user);
  if (!access?.context.canAdministerGroup) {
    return { error: NextResponse.json({ error: "Bracket Challenge commissioner access is required." }, { status: 403 }) };
  }
  return { access, userId: user.id, canCreateTest: user.systemRole === "super_admin" };
}

export async function GET() {
  const scope = await commissioner();
  if (scope.error) return scope.error;
  const { access, canCreateTest } = scope;
  const [contests, competitions] = await Promise.all([
    supabaseAdmin.from("bracket_contests").select("id, competition_id, status, lock_at, bracket_competitions(name, instance_key, metadata)")
      .eq("league_id", access.league.id).order("created_at", { ascending: false }),
    supabaseAdmin.from("bracket_competitions").select("id, name, season, format_key, instance_key, metadata, bracket_games(round_key, round_order, scheduled_at, status)")
      .eq("status", "open").order("season", { ascending: false }),
  ]);
  if (contests.error || competitions.error) return NextResponse.json({ error: "Unable to load Bracket Challenges." }, { status: 500 });
  const existing = new Set(contests.data.map((contest) => contest.competition_id));
  const tournaments = competitions.data.flatMap((competition) => {
    // Selection Day provisioning creates the approved 2026 official contests.
    const officialPilot = competition.format_key === "cfp" && competition.season === 2026 && competition.instance_key === "official";
    const games = competition.bracket_games;
    const kickoff = games.flatMap((game) => game.scheduled_at ? [Date.parse(game.scheduled_at)] : []);
    const firstGame = kickoff.length ? Math.min(...kickoff) : null;
    if (officialPilot || existing.has(competition.id) || competition.instance_key.startsWith("test-") ||
        competition.metadata?.fieldStatus === "placeholder" || !games.length ||
        games.some((game) => game.status !== "scheduled") || (firstGame !== null && firstGame <= Date.now())) return [];
    const rounds = [...new Set([...games].sort((a, b) => a.round_order - b.round_order).map((game) => game.round_key))];
    return [{ id: competition.id, name: competition.name, format: competition.format_key, rounds, firstGame }];
  });
  return NextResponse.json({
    groupName: access.context.group.name, leagueId: access.league.id, canCreateTest, tournaments,
    contests: contests.data.map((contest) => {
      const competition = Array.isArray(contest.bracket_competitions) ? contest.bracket_competitions[0] : contest.bracket_competitions;
      const name = competition?.name ?? "Bracket Challenge";
      return { id: contest.id, status: contest.status, deadline: contest.lock_at,
        name: competition?.metadata?.fieldStatus === "placeholder" ? name + " (historical test)" : name };
    }),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const scope = await commissioner();
  if (scope.error) return scope.error;
  const body = await request.json().catch(() => null);
  if (body?.leagueId !== scope.access.league.id) {
    return NextResponse.json({ error: "The active Group changed. Reload before creating a challenge." }, { status: 409 });
  }
  const isTest = body.mode === "test";
  if (isTest && !scope.canCreateTest) return NextResponse.json({ error: "Super-admin access is required to create test tournaments." }, { status: 403 });
  if ((!isTest && (body.mode !== "shared" || !Number.isSafeInteger(body.competitionId) || body.competitionId < 1)) ||
      (isTest && (typeof body.testName !== "string" || !body.testName.trim() || body.testName.trim().length > 80)) ||
      typeof body.deadline !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/.test(body.deadline) ||
      !(Date.parse(body.deadline) > Date.now()) ||
      !Number.isInteger(body.maxBrackets) || body.maxBrackets < 1 || body.maxBrackets > 100 ||
      typeof body.managed !== "boolean" || !body.roundPoints || typeof body.roundPoints !== "object" ||
      Array.isArray(body.roundPoints) || Object.values(body.roundPoints).some((value) => typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) {
    return NextResponse.json({ error: "Choose a tournament, a future deadline, a bracket limit, and valid round points." }, { status: 400 });
  }
  const result = await supabaseAdmin.rpc("create_bracket_commissioner_contest", {
    p_user_id: scope.userId, p_league_id: scope.access.league.id, p_competition_id: isTest ? null : body.competitionId,
    p_test_name: isTest ? body.testName.trim() : null, p_lock_at: body.deadline,
    p_max_brackets: body.maxBrackets, p_managed_allowed: body.managed, p_round_points: body.roundPoints,
  });
  if (result.error) return NextResponse.json({ error: result.error.message }, { status: 400 });
  return NextResponse.json({ contestId: result.data }, { status: 201 });
}
