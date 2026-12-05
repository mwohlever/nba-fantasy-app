-- Run against the isolated Bracket test schema used by bracket-official-setup.sql.
\set ON_ERROR_STOP on
begin;

update public.app_users set system_role = 'super_admin', is_active = true
where id = '00000000-0000-0000-0000-000000000101';

select public.manage_official_cfp_2026('00000000-0000-0000-0000-000000000101', 'create', null);

do $$
declare
  admin_id constant uuid := '00000000-0000-0000-0000-000000000101';
  member_id constant uuid := '00000000-0000-0000-0000-000000000102';
  competition_id_value bigint;
  game public.bracket_games%rowtype;
  original_revision timestamptz;
  original_entries jsonb;
begin
  if has_function_privilege('authenticated', 'public.correct_official_cfp_result(uuid,text,timestamptz,text,integer,integer,boolean)', 'execute')
    or not has_function_privilege('service_role', 'public.correct_official_cfp_result(uuid,text,timestamptz,text,integer,integer,boolean)', 'execute') then
    raise exception 'Incorrect correction RPC grants';
  end if;
  select id into strict competition_id_value from public.bracket_competitions where instance_key = 'official' and format_key = 'cfp' and season = 2026;
  select jsonb_agg(to_jsonb(e) order by e.id) into original_entries from public.bracket_entries e;
  -- A saved first-round result and its scheduled dependent game.
  update public.bracket_games set source_a_team_id = '8', source_b_team_id = '9',
    status = 'final', winner_team_id = '8', provider_event_id = '123456',
    metadata = '{"bracket_scoring_synced_winner":"8","bracket_official_result":{"home_team_id":"8","away_team_id":"9","home_score":24,"away_score":17,"completed":true}}'
    where competition_id = competition_id_value and game_key = 'r1-1' returning * into game;
  original_revision := game.updated_at;

  begin
    perform public.correct_official_cfp_result(member_id, 'r1-1', game.updated_at, '8', 31, 23, false);
    raise exception 'Expected member rejection';
  exception when others then
    if sqlerrm not like 'Super-admin access%' then raise; end if;
  end;
  begin
    perform public.correct_official_cfp_result(admin_id, 'r1-1', game.updated_at, '777', 31, 23, false);
    raise exception 'Expected canonical team rejection';
  exception when others then
    if sqlerrm not like 'The correction must match%' then raise; end if;
  end;

  set local role service_role;
  perform public.correct_official_cfp_result(admin_id, 'r1-1', game.updated_at, '8', 31, 23, false);
  reset role;
  select * into strict game from public.bracket_games where id = game.id;
  if game.winner_team_id <> '8' or game.metadata->'bracket_official_result'->>'home_score' <> '31'
    or game.metadata ? 'bracket_scoring_synced_winner' then raise exception 'Score-only correction was not queued'; end if;
  begin
    perform public.correct_official_cfp_result(admin_id, 'r1-1', original_revision, '8', 31, 23, false);
    raise exception 'Expected stale correction rejection';
  exception when others then
    if sqlerrm not like 'The result changed%' then raise; end if;
  end;

  begin
    perform public.correct_official_cfp_result(admin_id, 'r1-1', game.updated_at, '8', 14, 28, false);
    raise exception 'Expected unconfirmed reversal rejection';
  exception when others then
    if sqlerrm not like 'Explicitly confirm%' then raise; end if;
  end;

  update public.bracket_sync_state set lease_token = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '1 minute'
    where competition_id = competition_id_value;
  begin
    perform public.correct_official_cfp_result(admin_id, 'r1-1', game.updated_at, '8', 14, 28, true);
    raise exception 'Expected competing lease rejection';
  exception when others then
    if sqlerrm not like 'A result sync is in progress%' then raise; end if;
  end;
  update public.bracket_sync_state set lease_token = null, lease_expires_at = null where competition_id = competition_id_value;

  update public.bracket_games set status = 'in_progress' where competition_id = competition_id_value and game_key = 'qf-1';
  begin
    perform public.correct_official_cfp_result(admin_id, 'r1-1', game.updated_at, '8', 14, 28, true);
    raise exception 'Expected started downstream reversal rejection';
  exception when others then
    if sqlerrm not like 'A downstream game has started or finished%' then raise; end if;
  end;
  update public.bracket_games set status = 'scheduled' where competition_id = competition_id_value and game_key = 'qf-1';
  perform public.correct_official_cfp_result(admin_id, 'r1-1', game.updated_at, '8', 14, 28, true);
  select * into strict game from public.bracket_games where id = game.id;
  if game.winner_team_id <> '9' or game.metadata->'bracket_last_correction'->>'previous_winner' <> '8'
    or game.status <> 'final' then raise exception 'Approved reversal did not save'; end if;
  if (select jsonb_agg(to_jsonb(e) order by e.id) from public.bracket_entries e) is distinct from original_entries
    then raise exception 'Correction changed frozen entries'; end if;
end;
$$;
rollback;
