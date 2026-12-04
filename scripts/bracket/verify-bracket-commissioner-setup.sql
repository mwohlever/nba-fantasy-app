-- Read-only verification after 20261204000200. These queries do not create a tournament.
select
  to_regprocedure('public.create_bracket_commissioner_contest(uuid,uuid,bigint,text,timestamptz,integer,boolean,jsonb)') as contest_creation,
  to_regprocedure('public.manage_official_cfp_2026(uuid,text,jsonb)') as official_setup,
  has_function_privilege('service_role', 'public.manage_official_cfp_2026(uuid,text,jsonb)', 'execute') as service_can_manage,
  has_function_privilege('authenticated', 'public.manage_official_cfp_2026(uuid,text,jsonb)', 'execute') as direct_user_can_manage;

select tgname, tgenabled
from pg_trigger
where tgrelid = 'public.bracket_contests'::regclass
  and tgname in ('open_bracket_test_field', 'protect_staged_official_cfp_contest', 'protect_locked_bracket_contest', 'protect_locked_bracket_contest_at_commit')
order by tgname;

select p.id as competition_id, p.instance_key, p.status as tournament_status,
  c.id as contest_id, c.status as contest_status, c.lock_at,
  (select count(*) from public.bracket_entries e where e.contest_id = c.id) as entries
from public.bracket_competitions p
left join public.bracket_contests c on c.competition_id = p.id
where p.format_key = 'cfp' and p.season = 2026 and p.instance_key in ('legacy', 'official')
order by p.instance_key, c.id;
