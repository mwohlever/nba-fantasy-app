-- Read-only verification after the migration and after Selection Day staging.
select to_regprocedure('public.save_bracket_contest_selection(uuid,text,uuid,uuid,integer,text,text,integer)') as atomic_save,
  to_regprocedure('public.freeze_bracket_entry(bigint,boolean)') as freeze_rpc,
  has_function_privilege('service_role', 'public.admit_bracket_master_to_contest(uuid,uuid)', 'EXECUTE') as old_admission_enabled;

select g.name, g.id as group_id, l.id as league_id, c.id as contest_id,
  p.id as competition_id, p.instance_key, p.status as competition_status, c.status as contest_status,
  c.lock_at, c.lock_at at time zone 'America/New_York' as deadline_et, c.rules_snapshot,
  c.max_brackets_per_entrant, c.managed_entrants_allowed
from public.leagues l
join public.groups g on g.id = l.group_id
left join public.bracket_contests c on c.league_id = l.id
left join public.bracket_competitions p on p.id = c.competition_id
where l.id in ('48c15f73-7f52-416c-8153-21d82b38e3f4', '0d0688ee-7f06-4140-a47a-46b9280c6b2b')
order by g.name, p.instance_key;

select p.instance_key, p.id, count(distinct team.id) as teams, count(distinct game.id) as games,
  count(distinct game.id) filter (where game.scheduled_at is not null) as scheduled_games,
  count(distinct game.id) filter (where game.provider_event_id is not null) as bound_games,
  min(game.scheduled_at) as first_kickoff, count(distinct e.id) as existing_entries,
  count(distinct e.id) filter (where e.locked_at is not null) as frozen_entries
from public.bracket_competitions p
left join public.bracket_competition_teams team on team.competition_id = p.id
left join public.bracket_games game on game.competition_id = p.id
left join public.bracket_entries e on e.competition_id = p.id
where p.format_key = 'cfp' and p.season = 2026
group by p.id
order by p.instance_key;

select tgname, tgenabled
from pg_trigger
where tgname in (
  'require_bracket_save_rpc_for_picks', 'require_bracket_save_rpc_for_prediction',
  'require_bracket_save_rpc_for_initial_prediction', 'check_bracket_save_at_commit',
  'protect_frozen_bracket_entry_trigger', 'protect_locked_bracket_contest_at_commit'
)
order by tgname;
