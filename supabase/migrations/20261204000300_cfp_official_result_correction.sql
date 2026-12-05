begin;

-- One reviewed correction to a saved CFP final. The sync-state row serializes
-- this transaction with both the browser-triggered and background workers.
create function public.correct_official_cfp_result(
  p_user_id uuid,
  p_game_key text,
  p_expected_updated_at timestamptz,
  p_home_team_id text,
  p_home_score integer,
  p_away_score integer,
  p_confirm_winner_change boolean
) returns bigint
language plpgsql security invoker set search_path = public
as $$
declare
  v_competition_id bigint;
  v_lease_expires_at timestamptz;
  v_game public.bracket_games%rowtype;
  v_a text;
  v_b text;
  v_away text;
  v_winner text;
begin
  perform 1 from public.app_users
    where id = p_user_id and system_role = 'super_admin' and is_active for share;
  if not found then raise exception 'Super-admin access is required.'; end if;

  if p_expected_updated_at is null or p_home_score is null or p_away_score is null
    or least(p_home_score, p_away_score) < 0 or greatest(p_home_score, p_away_score) > 999
    or p_home_score = p_away_score then
    raise exception 'Enter the verified, non-tied final score for both teams.';
  end if;

  select id into strict v_competition_id from public.bracket_competitions
    where sport_key = 'college_football' and format_key = 'cfp' and season = 2026 and instance_key = 'official';
  insert into public.bracket_sync_state (competition_id) values (v_competition_id) on conflict do nothing;
  select lease_expires_at into v_lease_expires_at from public.bracket_sync_state
    where competition_id = v_competition_id for update;
  if v_lease_expires_at > clock_timestamp() then
    raise exception 'A result sync is in progress. Try again when it finishes.';
  end if;

  select * into strict v_game from public.bracket_games
    where competition_id = v_competition_id and game_key = p_game_key for update;
  if v_game.status <> 'final' or v_game.winner_team_id is null or v_game.provider_event_id is null then
    raise exception 'Only a recorded final with a saved ESPN binding can be corrected.';
  end if;
  if v_game.updated_at is distinct from p_expected_updated_at then
    raise exception 'The result changed. Reload it before saving a correction.';
  end if;

  select coalesce(v_game.source_a_team_id, a.winner_team_id), coalesce(v_game.source_b_team_id, b.winner_team_id)
    into v_a, v_b
    from (select 1) anchor
    left join public.bracket_games a
      on a.id = v_game.source_a_game_id and a.competition_id = v_competition_id and a.status = 'final'
    left join public.bracket_games b
      on b.id = v_game.source_b_game_id and b.competition_id = v_competition_id and b.status = 'final';
  if v_a is null or v_b is null or v_a = v_b or p_home_team_id is null or p_home_team_id not in (v_a, v_b) then
    raise exception 'The correction must match the two official participants.';
  end if;
  v_away := case when p_home_team_id = v_a then v_b else v_a end;
  v_winner := case when p_home_score > p_away_score then p_home_team_id else v_away end;

  if v_winner is distinct from v_game.winner_team_id then
    if p_confirm_winner_change is distinct from true then
      raise exception 'Explicitly confirm the winner change.';
    end if;
    -- In a played downstream matchup, a different feeder invalidates the result
    -- or live participants. Reconcile that exceptional case together with the
    -- affected games instead of deleting their records from this screen.
    if exists (
      with recursive downstream(id, status, winner_team_id) as (
        select g.id, g.status, g.winner_team_id from public.bracket_games g
        where g.competition_id = v_competition_id and v_game.id in (g.source_a_game_id, g.source_b_game_id)
        union
        select g.id, g.status, g.winner_team_id from public.bracket_games g join downstream d
          on d.id in (g.source_a_game_id, g.source_b_game_id)
        where g.competition_id = v_competition_id
      )
      select 1 from downstream where status <> 'scheduled' or winner_team_id is not null
    ) then
      raise exception 'A downstream game has started or finished. Reconcile those affected results before reversing this winner.';
    end if;
  end if;

  update public.bracket_games
    set winner_team_id = v_winner, updated_at = clock_timestamp(),
        metadata = (coalesce(v_game.metadata, '{}'::jsonb) - 'bracket_scoring_synced_winner') ||
          jsonb_build_object('bracket_official_result', jsonb_build_object(
            'provider_event_id', v_game.provider_event_id, 'home_team_id', p_home_team_id,
            'away_team_id', v_away, 'home_score', p_home_score, 'away_score', p_away_score, 'completed', true
          ), 'bracket_last_correction', jsonb_build_object(
            'user_id', p_user_id, 'at', clock_timestamp(), 'previous_winner', v_game.winner_team_id,
            'previous_result', v_game.metadata -> 'bracket_official_result'
          ))
    where id = v_game.id;
  return v_competition_id;
end;
$$;

revoke all on function public.correct_official_cfp_result(uuid, text, timestamptz, text, integer, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.correct_official_cfp_result(uuid, text, timestamptz, text, integer, integer, boolean)
  to service_role;

commit;
