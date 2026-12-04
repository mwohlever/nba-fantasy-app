-- Read-only. Run as the manual migration operator before applying the release migration.
select current_user as migration_role,
  to_regprocedure('public.admit_bracket_master_to_contest(uuid,uuid)') as legacy_admission,
  to_regprocedure('public.freeze_bracket_entry(bigint)') as legacy_freeze,
  to_regprocedure('public.replace_cfp_competition_field(bigint,jsonb)') as field_editor,
  to_regclass('public.bracket_sync_state') as sync_state,
  to_regprocedure('public.save_bracket_contest_selection(uuid,text,uuid,uuid,integer,text,text,integer)') as new_save_should_be_null;

select table_name, constraint_name
from information_schema.table_constraints
where table_schema = 'public' and constraint_name in (
  'bracket_competitions_format_season_key',
  'bracket_contests_league_competition_key',
  'bracket_master_brackets_entrant_number_key'
)
order by table_name;

select g.id as group_id, g.name, g.is_active, l.id as league_id, l.sport_key, l.game_mode, l.is_enabled
from public.leagues l join public.groups g on g.id = l.group_id
where l.id in ('48c15f73-7f52-416c-8153-21d82b38e3f4', '0d0688ee-7f06-4140-a47a-46b9280c6b2b')
order by g.name;

select c.id, c.league_id, c.competition_id, p.season, p.metadata ->> 'fieldStatus' as field_status,
  c.status, c.lock_at, count(e.id) as entries, count(e.id) filter (where e.locked_at is not null) as frozen_entries
from public.bracket_contests c
join public.bracket_competitions p on p.id = c.competition_id
left join public.bracket_entries e on e.contest_id = c.id
group by c.id, p.id
order by c.id;
