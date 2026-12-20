\set ON_ERROR_STOP on
-- Run exclusively against a fresh local PostgreSQL database.
create role anon;
create role authenticated;
create role service_role;
create table public.bracket_contests(id uuid primary key, competition_id bigint, status text);
insert into public.bracket_contests values
 ('00000000-0000-0000-0000-000000000001',1,'open'),
 ('00000000-0000-0000-0000-000000000002',1,'locked'),
 ('00000000-0000-0000-0000-000000000003',2,'open'),
 ('00000000-0000-0000-0000-000000000004',3,'setup');
\ir ../supabase/migrations/20261220000100_bracket_assistant_usage.sql

-- Minimal test helper, never installed in the production migration.
create function fixture_reserve(req int, usr int, contest int, cost bigint default 100, tournament bigint default 300, monthly bigint default 500,
  per_min int default 5, per_day int default 20, total int default 1000)
returns text language sql as $$
  select public.reserve_bracket_assistant_usage(
    ('10000000-0000-0000-0000-'||lpad(req::text,12,'0'))::uuid,
    ('20000000-0000-0000-0000-'||lpad(usr::text,12,'0'))::uuid,
    ('00000000-0000-0000-0000-'||lpad(contest::text,12,'0'))::uuid,
    'gpt-6-luna',cost,tournament,monthly,per_min,per_day,total)->>'status'
$$;
create function fixture_settle(req int, usr int, charged bigint default 30, outcome text default 'completed')
returns boolean language sql as $$
  select public.settle_bracket_assistant_usage(
    ('10000000-0000-0000-0000-'||lpad(req::text,12,'0'))::uuid,
    ('20000000-0000-0000-0000-'||lpad(usr::text,12,'0'))::uuid,
    charged,least(charged,20),100,40,100,1,outcome)
$$;
do $$ begin
  if not (select relrowsecurity from pg_class where oid='public.bracket_assistant_usage'::regclass) then raise exception 'RLS absent'; end if;
  if has_table_privilege('authenticated','public.bracket_assistant_usage','select') or has_table_privilege('anon','public.bracket_assistant_usage','insert')
    or has_table_privilege('service_role','public.bracket_assistant_usage','update')
    or has_function_privilege('authenticated','public.reserve_bracket_assistant_usage(uuid,uuid,uuid,text,bigint,bigint,bigint,integer,integer,integer)','execute')
    or has_function_privilege('anon','public.settle_bracket_assistant_usage(uuid,uuid,bigint,bigint,bigint,bigint,bigint,integer,text)','execute')
    or not has_function_privilege('service_role','public.reserve_bracket_assistant_usage(uuid,uuid,uuid,text,bigint,bigint,bigint,integer,integer,integer)','execute') then raise exception 'Permission failure'; end if;
  if fixture_reserve(1,1,1)<>'reserved' then raise exception 'Reservation failed'; end if;
  if fixture_reserve(2,1,2)<>'busy' then raise exception 'Concurrent user accepted'; end if;
  if fixture_reserve(1,2,1)<>'duplicate' then raise exception 'Duplicate accepted'; end if;
  if fixture_reserve(3,2,2,250)<>'budget_limit' then raise exception 'Shared tournament cap bypassed'; end if;
  if fixture_reserve(4,2,3,450,500)<>'budget_limit' then raise exception 'Monthly cap bypassed'; end if;
  if fixture_reserve(5,2,4)<>'invalid' then raise exception 'Setup accepted'; end if;
  if fixture_reserve(6,2,1,100,3000001)<>'invalid' then raise exception 'Invalid cap accepted'; end if;
  if fixture_settle(1,2) then raise exception 'Wrong user settlement accepted'; end if;
  if fixture_settle(1,1,101) then raise exception 'Overreservation settlement accepted'; end if;
  if fixture_settle(1,1,30,'uncertain') then raise exception 'Uncertain charge released'; end if;
  if not fixture_settle(1,1) or not fixture_settle(1,1) or fixture_settle(1,1,20) then raise exception 'Settlement idempotency failure'; end if;
  if fixture_reserve(7,1,2,100,300,500,1)<>'rate_limit' then raise exception 'Minute rate bypassed'; end if;
  if fixture_reserve(8,1,2,100,300,500,5,1)<>'rate_limit' then raise exception 'Day rate bypassed'; end if;
  if fixture_reserve(9,2,2,100,300,500,5,20,1)<>'rate_limit' then raise exception 'Tournament question cap bypassed'; end if;
  if fixture_reserve(10,2,2,250)<>'reserved' then raise exception 'Reconciled capacity not available'; end if;
  if not fixture_settle(10,2,250,'uncertain') then raise exception 'Uncertain settlement failed'; end if;
  if fixture_reserve(11,3,1,30)<>'budget_limit' then raise exception 'Uncertain charge lost'; end if;
  if fixture_reserve(12,4,3,200,300,500)<>'reserved' then raise exception 'Second tournament failed'; end if;
end $$;
-- Simulate a process that died without reconciling. Lease expiry permits new
-- requests but the abandoned reservation stays charged against both budgets.
update public.bracket_assistant_usage set lease_until=clock_timestamp()-interval '1 second'
where request_id='10000000-0000-0000-0000-000000000012';
do $$ begin
  if fixture_reserve(13,4,3,30,300,500)<>'budget_limit' then raise exception 'Expired reservation lost monthly charge'; end if;
  if (select charged_micros from public.bracket_assistant_usage where request_id='10000000-0000-0000-0000-000000000012')<>200 then raise exception 'Expired reservation refunded'; end if;
end $$;
-- Clear only the disposable fixture ledger for independent concurrency tests.
truncate public.bracket_assistant_usage;
