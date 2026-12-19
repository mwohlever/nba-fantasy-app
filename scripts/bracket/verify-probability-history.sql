-- Read-only verification after applying 20261219000100_bracket_probability_history.sql.
-- All values must be true. This does not create snapshots.
select
  to_regclass('public.bracket_probability_result_events') is not null as result_events_exists,
  to_regclass('public.bracket_probability_history') is not null as contest_history_exists,
  (select count(*) = 2 and bool_and(relrowsecurity) from pg_class
    where oid in ('public.bracket_probability_result_events'::regclass,'public.bracket_probability_history'::regclass)) as rls_enabled,
  exists (select 1 from pg_trigger where tgrelid='public.bracket_games'::regclass
    and tgname='queue_bracket_probability_result' and tgenabled='O' and tgdeferrable and tginitdeferred) as result_trigger_enabled,
  has_function_privilege('service_role','public.capture_bracket_probability_event(bigint)','execute')
    and has_function_privilege('service_role','public.bracket_probability_history_pending(bigint)','execute') as service_rpc_access,
  not has_function_privilege('authenticated','public.capture_bracket_probability_event(bigint)','execute')
    and not has_function_privilege('authenticated','public.bracket_probability_history_pending(bigint)','execute')
    and not has_function_privilege('anon','public.capture_bracket_probability_event(bigint)','execute')
    and not has_function_privilege('anon','public.bracket_probability_history_pending(bigint)','execute') as public_rpc_denied,
  not has_table_privilege('authenticated','public.bracket_probability_history','select')
    and not has_table_privilege('anon','public.bracket_probability_history','select')
    and not has_table_privilege('authenticated','public.bracket_probability_result_events','select')
    and not has_table_privilege('anon','public.bracket_probability_result_events','select') as public_history_denied,
  has_table_privilege('service_role','public.bracket_probability_history','select')
    and has_table_privilege('service_role','public.bracket_probability_history','insert')
    and not has_table_privilege('service_role','public.bracket_probability_history','update') as append_only_history;

-- After deploying, the first successful existing five-minute sync should
-- create an initial snapshot for each locked, fully frozen eligible contest.
-- Metadata only, no picks, predictions, participant names or probability values.
select c.id as contest_id, c.competition_id, count(h.event_id) as history_points,
  min(h.recorded_at) as first_recorded_at, max(h.recorded_at) as latest_recorded_at
from public.bracket_contests c
left join public.bracket_probability_history h on h.contest_id=c.id
where c.competition_id=3
group by c.id,c.competition_id order by c.id;
