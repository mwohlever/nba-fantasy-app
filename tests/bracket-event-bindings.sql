-- Run only in a disposable database with Bracket Challenge migrations installed.
\set ON_ERROR_STOP on
begin;
insert into public.app_users (id, system_role, is_active) values
 ('00000000-0000-0000-0000-000000000111', 'super_admin', true),
 ('00000000-0000-0000-0000-000000000112', 'user', true);

do $$
declare
  admin_id constant uuid := '00000000-0000-0000-0000-000000000111';
  member_id constant uuid := '00000000-0000-0000-0000-000000000112';
  official_id bigint;
  schedule jsonb;
  batch constant jsonb := '[
    {"game_key":"r1-1","expected_event_id":"101","event_id":"103"},
    {"game_key":"r1-2","expected_event_id":null,"event_id":"104"}
  ]';
begin
  assert has_function_privilege('service_role', 'public.update_official_cfp_bindings(uuid,jsonb,boolean)', 'execute');
  assert not has_function_privilege('authenticated', 'public.update_official_cfp_bindings(uuid,jsonb,boolean)', 'execute');
  assert not has_function_privilege('anon', 'public.update_official_cfp_bindings(uuid,jsonb,boolean)', 'execute');

  official_id := public.manage_official_cfp_2026(admin_id, 'create');
  select jsonb_agg(jsonb_build_object('game_key', game_key, 'site', 'Fixture ' || game_key,
    'kickoff', to_char(timestamp '2026-12-19 01:00:00' + (round_order-1) * interval '1 day' +
      (game_order-1) * interval '1 hour', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
  into schedule from public.bracket_games where competition_id = official_id;
  assert public.update_official_cfp_bindings(admin_id, schedule, true) = official_id;

  update public.bracket_games set scheduled_at = clock_timestamp() + interval '1 day', provider_event_id = '101'
    where competition_id = official_id and game_key = 'r1-1';
  update public.bracket_games set scheduled_at = clock_timestamp() - interval '1 day', provider_event_id = '102'
    where competition_id = official_id and game_key = 'r1-3';
  update public.bracket_competitions set status = 'open' where id = official_id;

  begin
    perform public.update_official_cfp_bindings(member_id, batch);
    raise exception 'Expected super-admin rejection';
  exception when others then
    if sqlerrm not like 'Super-admin access%' then raise; end if;
  end;
  begin
    perform public.update_official_cfp_bindings(admin_id, '[{"game_key":"r1-2","event_id":"102"}]');
    raise exception 'Expected duplicate rejection';
  exception when others then
    if sqlerrm not like 'An ESPN event is already bound%' then raise; end if;
  end;
  begin
    perform public.update_official_cfp_bindings(admin_id, batch ||
      '[{"game_key":"r1-3","expected_event_id":"102","event_id":"105"}]');
    raise exception 'Expected kickoff rejection';
  exception when others then
    if sqlerrm not like 'A game has started%' then raise; end if;
  end;
  assert (select provider_event_id from public.bracket_games where competition_id = official_id and game_key = 'r1-1') = '101';
  assert (select provider_event_id from public.bracket_games where competition_id = official_id and game_key = 'r1-2') is null;

  insert into public.bracket_sync_state (competition_id, lease_token, lease_expires_at)
    values (official_id, gen_random_uuid(), clock_timestamp() + interval '5 minutes');
  begin
    perform public.update_official_cfp_bindings(admin_id, batch);
    raise exception 'Expected active sync rejection';
  exception when others then
    if sqlerrm not like 'A result sync is in progress%' then raise; end if;
  end;
  update public.bracket_sync_state set lease_token = null, lease_expires_at = null where competition_id = official_id;

  assert public.update_official_cfp_bindings(admin_id, batch) = official_id;
  assert (select provider_event_id from public.bracket_games where competition_id = official_id and game_key = 'r1-1') = '103';
  assert (select provider_event_id from public.bracket_games where competition_id = official_id and game_key = 'r1-2') = '104';
  begin
    perform public.update_official_cfp_bindings(admin_id, batch);
    raise exception 'Expected stale edit rejection';
  exception when others then
    if sqlerrm not like 'A saved binding changed%' then raise; end if;
  end;
  update public.bracket_games set metadata = '{"bracket_official_result":{"completed":true}}'
    where competition_id = official_id and game_key = 'r1-1';
  begin
    perform public.update_official_cfp_bindings(admin_id, '[{"game_key":"r1-1","expected_event_id":"103","event_id":"106"}]');
    raise exception 'Expected recorded result rejection';
  exception when others then
    if sqlerrm not like 'A game has started%' then raise; end if;
  end;
end;
$$;
rollback;
