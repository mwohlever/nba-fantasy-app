-- Use only after independently confirming a final championship score with
-- the official source. Supply the ESPN event ID, home/away IDs and scores,
-- including overtime. Every placeholder must be replaced.
begin;

do $$
declare
  verified_event_id text := null;
  verified_home_id text := null;
  verified_away_id text := null;
  verified_home_score integer := null;
  verified_away_score integer := null;
  approve_winner_change boolean := false;
  corrected_winner text;
  official_competition_id bigint;
  sync_lease_expires_at timestamptz;
  final_game public.bracket_games%rowtype;
  source_a_winner text;
  source_b_winner text;
begin
  if verified_event_id is null or verified_home_id is null or verified_away_id is null
    or verified_home_id = verified_away_id or verified_home_score is null or verified_away_score is null
    or least(verified_home_score, verified_away_score) < 0 or verified_home_score = verified_away_score then
    raise exception 'Supply the verified final, event ID, both teams, and both scores.';
  end if;

  select id into strict official_competition_id from public.bracket_competitions
  where format_key = 'cfp' and season = 2026 and instance_key = 'official';
  insert into public.bracket_sync_state (competition_id) values (official_competition_id)
  on conflict (competition_id) do nothing;
  select lease_expires_at into strict sync_lease_expires_at from public.bracket_sync_state
  where competition_id = official_competition_id for update;
  if sync_lease_expires_at > clock_timestamp() then
    raise exception 'Wait for the current result sync to finish before applying this correction.';
  end if;

  select * into strict final_game from public.bracket_games
  where competition_id = official_competition_id and game_key = 'champ'
    and round_key = 'championship' and status = 'final' and provider_event_id = verified_event_id
  for update;

  select winner_team_id into strict source_a_winner from public.bracket_games
  where id = final_game.source_a_game_id and status = 'final';
  select winner_team_id into strict source_b_winner from public.bracket_games
  where id = final_game.source_b_game_id and status = 'final';

  if source_a_winner is null or source_b_winner is null or source_a_winner = source_b_winner
    or verified_home_id not in (source_a_winner, source_b_winner)
    or verified_away_id not in (source_a_winner, source_b_winner) then
    raise exception 'Correction does not match both canonical finalists.';
  end if;
  corrected_winner := case when verified_home_score > verified_away_score then verified_home_id else verified_away_id end;
  if corrected_winner is distinct from final_game.winner_team_id and not approve_winner_change then
    raise exception 'Verify the winner reversal and explicitly approve it before changing bracket points.';
  end if;

  update public.bracket_games
  set winner_team_id = corrected_winner,
    metadata = (case when corrected_winner is distinct from final_game.winner_team_id
      then metadata - 'bracket_scoring_synced_winner' else metadata end) || jsonb_build_object('bracket_official_result', jsonb_build_object(
    'provider_event_id', verified_event_id, 'home_team_id', verified_home_id, 'away_team_id', verified_away_id,
    'home_score', verified_home_score, 'away_score', verified_away_score, 'completed', true
  )), updated_at = clock_timestamp()
  where id = final_game.id;
end;
$$;

select game.game_key, game.winner_team_id, game.metadata -> 'bracket_official_result' as official_result
from public.bracket_games game join public.bracket_competitions competition on competition.id = game.competition_id
where competition.format_key = 'cfp' and competition.season = 2026 and competition.instance_key = 'official'
  and game.game_key = 'champ';

commit;
