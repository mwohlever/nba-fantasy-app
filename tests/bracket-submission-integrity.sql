-- PostgreSQL integration fixture. Run only in a disposable database with the
-- bracket migrations installed and minimal Groups/auth tables.
\set ON_ERROR_STOP on

grant usage on schema public to service_role, anon, authenticated;
grant select, update on all tables in schema public to service_role;
insert into public.app_users (id) values
  ('00000000-0000-0000-0000-000000000101'), ('00000000-0000-0000-0000-000000000102');
insert into public.groups (id) values
  ('00000000-0000-0000-0000-000000000201'), ('00000000-0000-0000-0000-000000000202');
insert into public.leagues (id, group_id, sport_key) values
  ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000201', 'bracket_challenge'),
  ('00000000-0000-0000-0000-000000000302', '00000000-0000-0000-0000-000000000202', 'bracket_challenge');
insert into public.group_memberships (group_id, user_id) values
  ('00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000101'),
  ('00000000-0000-0000-0000-000000000202', '00000000-0000-0000-0000-000000000101');
insert into public.bracket_entrants (id, entrant_kind, display_name, managing_user_id)
values ('00000000-0000-0000-0000-000000000501', 'managed', 'Managed test entrant', '00000000-0000-0000-0000-000000000101');
insert into public.bracket_competitions (id, sport_key, format_key, season, name)
values (10001, 'college_football', 'cfp', 2098, 'Isolated save test');
insert into public.bracket_games (id, competition_id, game_key, round_key, round_order, game_order,
  source_a_team_id, source_b_team_id, source_a_game_id, scheduled_at) values
  (10001, 10001, 'r1', 'first_round', 1, 1, 'a', 'b', null, clock_timestamp() + interval '1 day'),
  (10002, 10001, 'qf', 'quarterfinal', 2, 1, null, 'c', 10001, clock_timestamp() + interval '2 days'),
  (10003, 10001, 'other', 'first_round', 1, 2, 'd', 'e', null, clock_timestamp() + interval '1 day');
insert into public.bracket_contests (id, league_id, competition_id, status, lock_at, max_brackets_per_entrant, rules_version, rules_snapshot) values
  ('00000000-0000-0000-0000-000000000401','00000000-0000-0000-0000-000000000301', 10001, 'setup', null, 2, 7, '{"scoring":{"first_round":10,"quarterfinal":20}}'),
  ('00000000-0000-0000-0000-000000000402','00000000-0000-0000-0000-000000000302', 10001, 'open', null, 2, 3, '{"scoring":{"first_round":5,"quarterfinal":10}}');

create function pg_temp.save(p_contest text, p_game text, p_team text, p_total integer default null)
returns jsonb language sql as $$
  select public.save_bracket_contest_selection(
    '00000000-0000-0000-0000-000000000101', 'Test owner',
    ('00000000-0000-0000-0000-000000000' || p_contest)::uuid,
    '00000000-0000-0000-0000-000000000501', 2, p_game, p_team, p_total
  );
$$;

create function pg_temp.expect_error(sql_text text, expected text)
returns void language plpgsql as $$
begin
  begin
    execute sql_text;
  exception when others then
    if position(expected in sqlerrm) > 0 then return; end if;
    raise;
  end;
  raise exception 'Expected % from %', expected, sql_text;
end;
$$;

select pg_temp.expect_error($q$select pg_temp.save('401','r1','a')$q$, 'not open');
update public.bracket_contests set status = 'open' where id::text like '%401';
select pg_temp.expect_error($q$select pg_temp.save('401','qf','a')$q$, 'not eligible');

select pg_temp.expect_error($q$
  select public.save_bracket_contest_selection(
    '00000000-0000-0000-0000-000000000102', 'Other account',
    '00000000-0000-0000-0000-000000000401', '00000000-0000-0000-0000-000000000501', 2, 'r1', 'a', null
  )
$q$, 'membership is required');
insert into public.group_memberships (group_id, user_id) values
  ('00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000102');
select pg_temp.expect_error($q$
  select public.save_bracket_contest_selection(
    '00000000-0000-0000-0000-000000000102', 'Other account',
    '00000000-0000-0000-0000-000000000401', '00000000-0000-0000-0000-000000000501', 2, 'r1', 'a', null
  )
$q$, 'cannot manage this entrant');

set role anon;
select pg_temp.expect_error($q$select pg_temp.save('401','r1','a')$q$, 'permission denied');
reset role;

create function pg_temp.reject_admission() returns trigger language plpgsql as $$
begin
  raise exception 'Fixture rejected admission';
end;
$$;
create trigger fixture_admission_failure before insert on public.bracket_entries
for each row execute function pg_temp.reject_admission();
select pg_temp.expect_error($q$select pg_temp.save('401','r1','a')$q$, 'Fixture rejected admission');
do $$
begin
  if exists (select 1 from public.bracket_master_brackets where competition_id = 10001)
    or exists (select 1 from public.bracket_entries where competition_id = 10001) then
    raise exception 'A failed admission leaked a master, a pick, or an entry.';
  end if;
end;
$$;
drop trigger fixture_admission_failure on public.bracket_entries;

set role service_role;
select pg_temp.save('401','r1','a');
select pg_temp.save('401','qf','a');
select pg_temp.save('401','other','d');
select pg_temp.save('401',null,null,61);
select pg_temp.expect_error($q$
  update public.bracket_master_picks set picked_team_id = 'b' where competition_id = 10001 and game_id = 10001
$q$, 'atomic save RPC');
select pg_temp.expect_error($q$
  update public.bracket_master_brackets set tiebreaker_value = 0 where competition_id = 10001
$q$, 'atomic save RPC');

reset role;

update public.bracket_contests set lock_at = clock_timestamp() - interval '1 second' where id::text like '%401';
select pg_temp.expect_error($q$select pg_temp.save('401','r1','b')$q$, 'locked');
select pg_temp.expect_error($q$select pg_temp.save('401',null,null,11)$q$, 'locked');
select pg_temp.expect_error($q$update public.bracket_contests set rules_version = 8 where id::text like '%401'$q$, 'frozen');
select pg_temp.expect_error($q$update public.bracket_contests set lock_at = null where id::text like '%401'$q$, 'frozen');
select pg_temp.expect_error($q$update public.bracket_contests set status = 'setup' where id::text like '%401'$q$, 'frozen');

set role service_role;
select pg_temp.save('402','r1','b');
select pg_temp.save('402',null,null,72);
reset role;
do $$
declare snapshot public.bracket_entries%rowtype;
begin
  select * into strict snapshot from public.bracket_entries where contest_id::text like '%401';
  if snapshot.locked_at is null or snapshot.rules_version <> 7 or snapshot.tiebreaker_value <> 61
    or snapshot.rules_snapshot #>> '{scoring,first_round}' <> '10'
    or snapshot.picks_snapshot <> '{"r1":"a","qf":"a","other":"d"}'::jsonb then
    raise exception 'Early Group snapshot was changed by the later Group edit.';
  end if;
  if exists (select 1 from public.bracket_master_picks where competition_id = 10001 and game_id = 10002)
    or not exists (select 1 from public.bracket_master_picks where competition_id = 10001 and game_id = 10003 and picked_team_id = 'd') then
    raise exception 'Downstream clearing altered the wrong picks.';
  end if;
end;
$$;
select pg_temp.expect_error($q$update public.bracket_entries set tiebreaker_value = 0 where contest_id::text like '%401'$q$, 'immutable');

-- Exercise the commit guard even though the first check and all writes ran.
update public.bracket_contests set lock_at = clock_timestamp() + interval '2 seconds' where id::text like '%402';
do $$
begin
  begin
    perform pg_temp.save('402','qf','b');
    perform pg_sleep(2.1);
    set constraints check_bracket_save_at_commit immediate;
    raise exception 'Expected deadline to reject the pending commit.';
  exception when others then
    if position('can no longer be edited' in sqlerrm) = 0 then raise; end if;
  end;
  if exists (select 1 from public.bracket_master_picks where competition_id = 10001 and game_id = 10002) then
    raise exception 'The failed commit leaked a pick.';
  end if;
end;
$$;

set role service_role;
select public.freeze_bracket_entry(id) from public.bracket_entries where contest_id::text like '%402';
reset role;
do $$
begin
  if not exists (select 1 from public.bracket_entries where contest_id::text like '%402'
    and rules_version = 3 and tiebreaker_value = 72 and picks_snapshot = '{"r1":"b","other":"d"}') then
    raise exception 'Scheduled snapshot copied the wrong state.';
  end if;
end;
$$;
