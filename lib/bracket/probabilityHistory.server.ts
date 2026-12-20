import "server-only";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { analyzeCompetitionProbability } from "./competitionProbability";
import { loadContestRatingInputs } from "./contestProbability.server";
import { bracketTopologyFromRows } from "./persistence";
import { bracketScoringRulesFromSnapshot } from "./scoring";
import { effectiveBracketLockAt, shouldFreezeBracketEntry } from "./lifecycle";
import { bracketScoringPending } from "./resultReadiness";
import { officialChampionshipTotal } from "./ranking";
import { cfpMatchupVenue, probabilitySnapshotFresh, probabilityRefreshMs, type ProbabilitySnapshot } from "./probabilityModel";
import { firstPlaceHistoryMetrics, type ProbabilityHistoryPoint, type ProbabilityMetrics, type ProbabilityResultState } from "./probabilityHistory";

export type HistoricalReconstruction = {
  asOf: string;
  sequence: number;
  resultState: ProbabilityResultState;
  ratingKey: string;
};
type Event = { id: number; observed_at: string; result_state: ProbabilityResultState };
type HistoryRow = { event_id: number; recorded_at: string; provenance: ProbabilityHistoryPoint["provenance"];
  rating_inputs: (ProbabilitySnapshot & { reconstruction?: HistoricalReconstruction }) | null; input_key: string; model_version: string | null; metrics: ProbabilityMetrics;
  bracket_probability_result_events: Event };
const selection = "event_id,recorded_at,provenance,rating_inputs,input_key,model_version,metrics,bracket_probability_result_events(id,observed_at,result_state)";

export async function readProbabilityHistory(contestId: string, entryIds: number[]): Promise<ProbabilityHistoryPoint[]> {
  try {
    const response = await supabaseAdmin.from("bracket_probability_history").select(selection).eq("contest_id", contestId).order("event_id").order("recorded_at");
    if (response.error) return [];
    return (response.data as unknown as HistoryRow[]).filter((row) => row.metrics.length === entryIds.length &&
      row.metrics.every((entry) => entryIds.includes(entry.entryId))).map((row): ProbabilityHistoryPoint => {
      // Retrospective estimates are attached to a real observation for FK
      // integrity. Their explicitly archived earlier state is never a sync event.
      const reconstructed = row.input_key.startsWith("reconstructed:") ? row.rating_inputs?.reconstruction : undefined;
      return {
        eventId: reconstructed ? -1000 + reconstructed.sequence : row.event_id,
        observedAt: reconstructed?.asOf ?? row.bracket_probability_result_events.observed_at, recordedAt: row.recorded_at,
        provenance: reconstructed ? "reconstructed" : row.provenance, inputKey: reconstructed?.ratingKey ?? row.input_key,
        modelVersion: row.model_version, ratingObservedAt: row.rating_inputs?.observedAt ?? null,
        resultState: reconstructed?.resultState ?? row.bracket_probability_result_events.result_state, entries: row.metrics,
      };
    }).sort((a,b) => a.eventId-b.eventId || a.recordedAt.localeCompare(b.recordedAt));
  } catch { return []; }
}

/** Only the existing leased result worker calls this. The durable event stream
 * survives scoring failures and correction transactions. Never writes on reads. */
export async function captureProbabilityHistory(competitionId: number) {
  const competition = await supabaseAdmin.from("bracket_competitions").select("season,sport_key,format_key,instance_key").eq("id", competitionId).single();
  if (competition.error) throw competition.error;
  if (competition.data.sport_key !== "college_football" || competition.data.format_key !== "cfp" || competition.data.instance_key?.startsWith("test-")) return;
  const [games, contests, teams] = await Promise.all([
    supabaseAdmin.from("bracket_games").select("*").eq("competition_id", competitionId).order("round_order").order("game_order"),
    supabaseAdmin.from("bracket_contests").select("id,status,lock_at").eq("competition_id", competitionId),
    supabaseAdmin.from("bracket_competition_teams").select("seed,provider_team_id,display_name").eq("competition_id", competitionId),
  ]);
  if (games.error || contests.error || teams.error) throw new Error("Cannot load probability history inputs.");
  if (teams.data.length !== 12 || games.data.length !== 11 || games.data.some((game) => bracketScoringPending(game.status, game.winner_team_id, game.metadata))) return;
  const locked = contests.data.filter((contest) => contest.status !== "setup" && shouldFreezeBracketEntry({
    contestStatus: contest.status, contestLockAt: effectiveBracketLockAt(contest.lock_at, games.data.map((game) => ({ scheduledAt: game.scheduled_at, status: game.status }))),
  }));
  if (!locked.length) return;
  const captured = await supabaseAdmin.rpc("capture_bracket_probability_event", { p_competition_id: competitionId });
  if (captured.error) throw captured.error;
  const events = await supabaseAdmin.from("bracket_probability_result_events").select("id,observed_at,result_state").eq("competition_id", competitionId).lte("id", captured.data).order("id");
  if (events.error) throw events.error;
  const latest = (events.data as Event[]).at(-1);
  if (!latest) return;
  // A correction may commit while the worker is loading data. Wait until the
  // latest event agrees with the scoring-ready version that was read above.
  const finalGames = games.data.filter((game) => game.status === "final" && game.winner_team_id);
  if (Object.keys(latest.result_state).length !== finalGames.length ||
      finalGames.some((game) => latest.result_state[game.game_key]?.winner !== game.winner_team_id ||
        JSON.stringify(latest.result_state[game.game_key]?.score) !== JSON.stringify(game.metadata?.bracket_official_result ?? null))) return;
  const topology = bracketTopologyFromRows(games.data);
  const mappedTeams = teams.data.map((team) => ({ providerTeamId: String(team.provider_team_id), displayName: team.display_name, seed: team.seed }));
  const seeds = Object.fromEntries(mappedTeams.map((team) => [team.providerTeamId, team.seed]));
  let ratings: Promise<ProbabilitySnapshot | null> | undefined;
  for (const contest of locked) {
    const [cohort, prior] = await Promise.all([
      supabaseAdmin.from("bracket_entries").select("id,locked_at,picks_snapshot,rules_snapshot,tiebreaker_value").eq("contest_id", contest.id).eq("competition_id", competitionId),
      supabaseAdmin.from("bracket_probability_history").select(selection).eq("contest_id", contest.id).not("input_key", "like", "reconstructed:%").order("event_id", { ascending: false }).order("recorded_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (cohort.error || prior.error) throw new Error("Cannot load frozen probability history cohort.");
    if (!cohort.data.length || cohort.data.some((entry) => !entry.locked_at || !entry.picks_snapshot || !entry.rules_snapshot)) continue;
    const entries = cohort.data.map((entry) => ({ id: Number(entry.id), label: String(entry.id), picks: entry.picks_snapshot,
      rules: bracketScoringRulesFromSnapshot(entry.rules_snapshot, topology), rulesSnapshot: entry.rules_snapshot, frozenPrediction: entry.tiebreaker_value }));
    const previous = prior.data as unknown as HistoryRow | null;
    const refreshing = previous?.event_id === latest.id;
    if (refreshing && Object.keys(latest.result_state).length === topology.games.length) continue;
    const pending = previous && !refreshing ? (events.data as Event[]).filter((event) => event.id > previous.event_id) : [latest];
    let archived = previous?.rating_inputs ?? null;
    for (const event of pending) {
      const current = event.id === latest.id;
      const results = Object.fromEntries(Object.entries(event.result_state).map(([key, value]) => [key, value.winner]));
      const total = officialChampionshipTotal(games.data.map((game) => ({
        roundKey: game.round_key, status: results[game.game_key] ? "final" : "scheduled", winnerTeamId: results[game.game_key] ?? null,
        metadata: { bracket_official_result: event.result_state[game.game_key]?.score },
      })));
      const remaining = topology.games.some((game) => !results[game.id]);
      let input = archived && (!remaining || probabilitySnapshotFresh(archived, Date.parse(event.observed_at))) ? archived : null;
      // A late worker can replay an earlier result only using an archived input
      // that was valid at that result. Never backfill with subsequently fetched ratings.
      const refreshDue = !archived || Date.now() - Date.parse(archived.observedAt) >= probabilityRefreshMs;
      if (remaining && (refreshing && refreshDue || !input || !previous)) {
        ratings ??= loadContestRatingInputs(competition.data.season, mappedTeams);
        const candidate = await ratings;
        if (candidate && probabilitySnapshotFresh(candidate, current ? Date.now() : Date.parse(event.observed_at))) input = candidate;
      }
      if (remaining && !input) continue;
      const inputKey = input ? createHash("sha256").update(JSON.stringify([input.modelVersion, input.sport, input.season,
        Object.entries(input.teams).sort(([a],[b]) => a.localeCompare(b)).map(([id, rating]) => [id,rating.elo,rating.games,rating.scored,rating.allowed])])).digest("hex") : "official-final";
      if (refreshing && previous?.input_key === inputKey) continue;
      const forecast = analyzeCompetitionProbability({ topology, results, entries, poolState: "available", snapshot: input,
        officialTotal: total, venue: (game, participants) => cfpMatchupVenue(game, participants, seeds),
        now: previous && !refreshing && input && Date.parse(input.observedAt) <= Date.parse(event.observed_at) ? Date.parse(event.observed_at) : Date.now() });
      if (forecast.status !== "available") continue;
      const provenance = !previous ? "baseline" : refreshing ? "rating_refresh" : input && Date.parse(input.observedAt) <= Date.parse(event.observed_at) ? "archived_ratings" : "recorded";
      const saved = await supabaseAdmin.from("bracket_probability_history").upsert({
        contest_id: contest.id, event_id: event.id, input_key: inputKey, provenance, rating_inputs: input, model_version: forecast.modelVersion ?? input?.modelVersion ?? null,
        metrics: firstPlaceHistoryMetrics(forecast.entries),
      }, { onConflict: "contest_id,event_id,input_key", ignoreDuplicates: true });
      if (saved.error) throw saved.error;
      archived = input;
    }
  }
}
