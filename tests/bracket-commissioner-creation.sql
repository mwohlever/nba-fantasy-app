-- Run in the disposable bracket fixture database after bracket-submission-integrity.sql.
\set ON_ERROR_STOP on
begin;

update public.app_users set system_role = 'super_admin' where id = '00000000-0000-0000-0000-000000000101';
update public.group_memberships set role = 'admin' where user_id = '00000000-0000-0000-0000-000000000102';
insert into public.bracket_competitions (id, sport_key, format_key, season, status, name)
values (10010, 'college_football', 'cfp', 2097, 'open', 'Shared tournament fixture');
insert into public.bracket_games (competition_id, game_key, round_key, round_order, game_order, source_a_team_id, source_b_team_id, scheduled_at)
values (10010, 'champ', 'championship', 1, 1, 'a', 'b', clock_timestamp() + interval '5 days');

do $$
declare
  first_league constant uuid := '00000000-0000-0000-0000-000000000301';
  second_league constant uuid := '00000000-0000-0000-0000-000000000302';
  super_admin constant uuid := '00000000-0000-0000-0000-000000000101';
  commissioner constant uuid := '00000000-0000-0000-0000-000000000102';
  deadline timestamptz := clock_timestamp() + interval '2 days';
  points constant jsonb := '{"first_round":10,"quarterfinal":20,"semifinal":40,"championship":80}';
  test_contest uuid;
  test_competition bigint;
  legacy_before jsonb;
begin
  select jsonb_agg(to_jsonb(e) order by id) into legacy_before from public.bracket_entries e where competition_id = 10001;
  perform public.create_bracket_commissioner_contest(commissioner, first_league, 10010, null, deadline, 2, true, '{"championship":80}');
  perform public.create_bracket_commissioner_contest(super_admin, second_league, 10010, null, deadline, 1, false, '{"championship":50}');
  assert (select count(*) from public.bracket_contests where competition_id = 10010 and status = 'setup') = 2;
  begin
    perform public.create_bracket_commissioner_contest(commissioner, first_league, 10010, null, deadline, 2, true, '{"championship":80}');
    raise exception 'Expected duplicate rejection.';
  exception when others then
    if position('already has a contest' in sqlerrm) = 0 then raise; end if;
  end;
  begin
    perform public.create_bracket_commissioner_contest(commissioner, second_league, 10010, null, deadline, 2, true, '{"championship":80}');
    raise exception 'Expected Group authorization rejection.';
  exception when others then
    if position('commissioner access' in sqlerrm) = 0 then raise; end if;
  end;
  begin
    perform public.create_bracket_commissioner_contest(commissioner, first_league, null, 'Forbidden test', deadline, 2, true, points);
    raise exception 'Expected super-admin rejection.';
  exception when others then
    if position('Super-admin access' in sqlerrm) = 0 then raise; end if;
  end;

  test_contest := public.create_bracket_commissioner_contest(super_admin, first_league, null, 'Practice', deadline, 2, true, points);
  select competition_id into strict test_competition from public.bracket_contests where id = test_contest;
  assert (select count(*) from public.bracket_games where competition_id = test_competition) = 11;
  assert (select instance_key from public.bracket_competitions where id = test_competition) like 'test-%';
  begin
    update public.bracket_contests set status = 'open' where id = test_contest;
    raise exception 'Expected field readiness rejection.';
  exception when others then
    if position('Save all 12' in sqlerrm) = 0 then raise; end if;
  end;
  perform public.replace_cfp_competition_field(test_competition, (
    select jsonb_agg(jsonb_build_object('seed', seed, 'provider_team_id', seed::text, 'display_name', 'Team ' || seed))
    from generate_series(1, 12) seed
  ));
  update public.bracket_contests set status = 'open' where id = test_contest;
  assert (select status from public.bracket_competitions where id = test_competition) = 'open';
  perform public.save_bracket_contest_selection(super_admin, 'Test admin', test_contest, null, 1, 'r1-1', '8', null);
  assert (select count(*) from public.bracket_entries where contest_id = test_contest) = 1;
  assert legacy_before = (select jsonb_agg(to_jsonb(e) order by id) from public.bracket_entries e where competition_id = 10001);
end;
$$;

rollback;
