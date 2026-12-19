\set ON_ERROR_STOP on
-- Run only in a disposable PostgreSQL database. Minimal schema reproduces
-- the referenced tables, exercising the actual migration and deferred trigger.
create role anon;
create role authenticated;
create role service_role;
create table public.bracket_competitions(id bigint primary key, sport_key text, format_key text, instance_key text);
create table public.bracket_games(id bigint primary key, competition_id bigint references public.bracket_competitions(id),
  game_key text, round_key text, status text, winner_team_id text, metadata jsonb);
create table public.bracket_contests(id uuid primary key, competition_id bigint, status text);
create table public.bracket_entries(id bigint primary key, contest_id uuid, locked_at timestamptz);
\ir ../supabase/migrations/20261219000100_bracket_probability_history.sql
insert into public.bracket_competitions values (1,'college_football','cfp','official');
insert into public.bracket_games values (1,1,'r1','first_round','scheduled',null,'{}'), (2,1,'qf','quarterfinal','scheduled',null,'{}');
insert into public.bracket_contests values ('00000000-0000-0000-0000-000000000001',1,'open');
insert into public.bracket_entries values (1,'00000000-0000-0000-0000-000000000001',now());
select public.capture_bracket_probability_event(1);
select public.capture_bracket_probability_event(1);
update public.bracket_games set status='final',winner_team_id='A',metadata='{"bracket_official_result":{"home_score":24,"away_score":10}}' where id=1;
update public.bracket_games set status='final',winner_team_id='A' where id=2;
begin;
update public.bracket_games set status='scheduled',winner_team_id=null where id=2;
update public.bracket_games set winner_team_id='B',metadata='{"bracket_official_result":{"home_score":10,"away_score":24}}' where id=1;
commit;
update public.bracket_games set metadata=metadata || '{"bracket_scoring_synced_winner":"B"}' where id=1;
do $$
begin
  if (select count(*) from public.bracket_probability_result_events) <> 4 then raise exception 'Unexpected event count'; end if;
  if (select result_state from public.bracket_probability_result_events order by id desc limit 1) <> '{"r1":{"winner":"B","score":{"home_score":10,"away_score":24},"round":"first_round","roundSize":1}}'::jsonb then raise exception 'Incompatible correction state'; end if;
  if not public.bracket_probability_history_pending(1) then raise exception 'Missing history should be pending'; end if;
  if has_table_privilege('authenticated','public.bracket_probability_history','select') or has_function_privilege('authenticated','public.capture_bracket_probability_event(bigint)','execute') then raise exception 'History privacy failure'; end if;
end $$;
insert into public.bracket_probability_history(contest_id,event_id,input_key,provenance,metrics)
select '00000000-0000-0000-0000-000000000001',max(id),'fixture','baseline','[]' from public.bracket_probability_result_events
on conflict do nothing;
insert into public.bracket_probability_history(contest_id,event_id,input_key,provenance,metrics)
select '00000000-0000-0000-0000-000000000001',max(id),'fixture','baseline','[]' from public.bracket_probability_result_events
on conflict do nothing;
do $$ begin
  if (select count(*) from public.bracket_probability_history) <> 1 or public.bracket_probability_history_pending(1) then raise exception 'Snapshot not idempotent'; end if;
end $$;
update public.bracket_games set metadata='{"bracket_official_result":{"home_score":10,"away_score":25}}' where id=1;
do $$ begin
  if (select count(*) from public.bracket_probability_result_events) <> 5 or not public.bracket_probability_history_pending(1) then raise exception 'Score correction was not queued'; end if;
end $$;
