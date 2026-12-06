-- Isolated PostgreSQL only. Uses the existing submission fixture and rolls back.
\set ON_ERROR_STOP on
begin;
update public.app_users set system_role = 'super_admin' where id = '00000000-0000-0000-0000-000000000101';
insert into public.groups (id) values ('2ac845fb-93c8-4781-aa38-e206a76f46cb'), ('63611049-f66a-46e2-9851-a9851c7f047b');
insert into public.leagues (id, group_id, sport_key) values
 ('48c15f73-7f52-416c-8153-21d82b38e3f4','2ac845fb-93c8-4781-aa38-e206a76f46cb','bracket_challenge'),
 ('0d0688ee-7f06-4140-a47a-46b9280c6b2b','63611049-f66a-46e2-9851-a9851c7f047b','bracket_challenge');
insert into public.bracket_competitions (id,sport_key,format_key,season,name,metadata)
values (10020,'college_football','cfp',2026,'Historical placeholder','{"fieldStatus":"placeholder"}');
insert into public.bracket_contests (id,league_id,competition_id,status)
values ('ad106222-1be6-4efa-9c1e-640d166bf758','0d0688ee-7f06-4140-a47a-46b9280c6b2b',10020,'locked');

do $$
declare
  operator constant uuid := '00000000-0000-0000-0000-000000000101';
  group_admin constant uuid := '00000000-0000-0000-0000-000000000102';
  official_id bigint;
  schedule jsonb;
  source text;
  staged_settings jsonb;
begin
  begin
    perform public.manage_official_cfp_2026(group_admin, 'create');
    raise exception 'Expected super-admin rejection.';
  exception when others then
    if position('Super-admin access' in sqlerrm) = 0 then raise; end if;
  end;

  official_id := public.manage_official_cfp_2026(operator, 'create');
  assert public.manage_official_cfp_2026(operator, 'create') = official_id;
  assert official_id <> 10020;
  assert (select count(*) from public.bracket_games where competition_id = official_id) = 11;
  perform public.manage_official_cfp_2026(operator, 'contests');
  perform public.manage_official_cfp_2026(operator, 'contests');
  assert (select count(*) from public.bracket_contests where competition_id = official_id and status = 'setup') = 2;
  assert (select status from public.bracket_contests where id = 'ad106222-1be6-4efa-9c1e-640d166bf758') = 'locked';

  begin
    update public.bracket_contests set status = 'locked' where competition_id = official_id;
    raise exception 'Expected staged contest protection.';
  exception when others then
    if position('Open official CFP submissions' in sqlerrm) = 0 then raise; end if;
  end;

  if clock_timestamp() < '2026-12-06T12:00:00-05:00'::timestamptz then
    begin
      perform public.manage_official_cfp_2026(operator, 'publish');
      raise exception 'Expected Selection Day gate.';
    exception when others then
      if position('Selection Day' in sqlerrm) = 0 then raise; end if;
    end;
  end if;
  -- Simulate Selection Day in the disposable transaction, leaving the checked-in
  -- production date guard untouched. This also lets the test run after the season.
  select pg_get_functiondef('public.manage_official_cfp_2026(uuid,text,jsonb)'::regprocedure) into source;
  source := replace(source, 'clock_timestamp()', '''2026-12-06T20:00:00Z''::timestamptz');
  execute source;
  begin
    perform public.manage_official_cfp_2026(operator, 'publish');
    raise exception 'Expected incomplete field rejection.';
  exception when others then
    if position('Save all 12' in sqlerrm) = 0 then raise; end if;
  end;

  perform public.replace_cfp_competition_field(official_id, (
    select jsonb_agg(jsonb_build_object('seed', i, 'provider_team_id', i::text, 'display_name', 'Fixture ' || i))
    from generate_series(1,12) i
  ));
  select jsonb_agg(jsonb_build_object('game_key', game_key, 'site', 'Fixture ' || game_key,
    'kickoff', to_char('2026-12-19T01:00:00Z'::timestamptz at time zone 'UTC' + (round_order-1) * interval '1 day' +
      (game_order-1) * interval '1 hour', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
  into schedule from public.bracket_games where competition_id = official_id;
  perform public.manage_official_cfp_2026(operator, 'schedule', schedule);
  update public.bracket_contests set max_brackets_per_entrant = 1, managed_entrants_allowed = false,
    lock_at = '2026-12-18T23:00:00Z',
    rules_snapshot = jsonb_set(rules_snapshot, '{scoring,roundPoints,first_round}', '7'),
    rules_version = rules_version + 1
  where competition_id = official_id and league_id = '48c15f73-7f52-416c-8153-21d82b38e3f4';
  update public.bracket_contests set lock_at = null
  where competition_id = official_id and league_id = '0d0688ee-7f06-4140-a47a-46b9280c6b2b';
  select jsonb_agg(to_jsonb(c) - 'status' - 'updated_at' order by c.id)
  into staged_settings from public.bracket_contests c where c.competition_id = official_id;
  perform public.manage_official_cfp_2026(operator, 'contests');
  execute replace(source, '2026-12-06T20:00:00Z', '2026-12-19T00:00:00Z');
  begin
    perform public.manage_official_cfp_2026(operator, 'publish');
    raise exception 'Expected expired Group deadline rejection.';
  exception when others then
    if position('effective submission deadlines' in sqlerrm) = 0 then raise; end if;
  end;
  execute source;
  perform public.manage_official_cfp_2026(operator, 'publish');
  assert staged_settings = (select jsonb_agg(to_jsonb(c) - 'status' - 'updated_at' order by c.id)
    from public.bracket_contests c where c.competition_id = official_id);
  assert (select count(*) from public.bracket_contests where competition_id = official_id and status = 'open') = 2;
  assert (select status from public.bracket_contests where id = 'ad106222-1be6-4efa-9c1e-640d166bf758') = 'locked';
  begin
    perform public.manage_official_cfp_2026(operator, 'schedule', schedule);
    raise exception 'Expected schedule freeze.';
  exception when others then
    if position('schedule is frozen' in sqlerrm) = 0 then raise; end if;
  end;
  schedule := jsonb_set(schedule, '{0,event_id}', '"12345"');
  perform public.manage_official_cfp_2026(operator, 'bindings', schedule);
  assert (select count(*) from public.bracket_games where competition_id = official_id and provider_event_id = '12345') = 1;
end;
$$;

rollback;
