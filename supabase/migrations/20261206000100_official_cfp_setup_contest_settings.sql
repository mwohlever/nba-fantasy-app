begin;

-- Keep publication centralized while allowing commissioner edits to a Setup contest.
create or replace function public.protect_staged_official_cfp_contest()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists (
    select 1 from public.bracket_competitions where id = old.competition_id
      and format_key = 'cfp' and season = 2026 and instance_key = 'official' and status = 'setup'
  ) then
    if new.status is distinct from 'setup' then
      raise exception 'Open official CFP submissions from the official tournament setup.';
    end if;
    if new.lock_at is distinct from old.lock_at and new.lock_at <= clock_timestamp() then
      raise exception 'Choose a future deadline or leave it empty to use the first kickoff.';
    end if;
  end if;
  return new;
end;
$$;

-- The provisioning defaults initialize new contests. Publication uses the saved values.
create or replace function public.manage_official_cfp_2026(
  p_user_id uuid, p_action text, p_schedule jsonb default null
) returns bigint language plpgsql security definer set search_path = public as $$
declare
  approved_leagues constant uuid[] := array[
    '48c15f73-7f52-416c-8153-21d82b38e3f4'::uuid, '0d0688ee-7f06-4140-a47a-46b9280c6b2b'::uuid
  ];
  deadline constant timestamptz := '2026-12-19T01:00:00Z';
  rules constant jsonb := '{"scoring":{"roundPoints":{"first_round":10,"quarterfinal":20,"semifinal":40,"championship":80}},"tiebreaker":"closest_championship_total"}';
  competition public.bracket_competitions%rowtype;
  league_id_value uuid;
  first_kickoff timestamptz;
  last_kickoff timestamptz;
begin
  perform 1 from public.app_users where id = p_user_id and system_role = 'super_admin' and is_active for share;
  if not found then raise exception 'Super-admin access is required.'; end if;
  perform pg_advisory_xact_lock(20261204, 1);
  if p_action = 'create' then
    insert into public.bracket_competitions (sport_key, format_key, season, instance_key, name, status, provider, metadata)
    values ('college_football', 'cfp', 2026, 'official', '2026–27 College Football Playoff', 'setup', 'espn',
      '{"topology":"12-team-cfp","fieldStatus":"official","teamCount":12,"gameCount":11}')
    on conflict (format_key, season, instance_key) do nothing returning * into competition;
    if found then
      perform public.seed_cfp_bracket_graph(competition.id);
      return competition.id;
    end if;
  end if;

  select * into competition from public.bracket_competitions
  where format_key = 'cfp' and season = 2026 and instance_key = 'official' for update;
  if not found then raise exception 'Create the official tournament first.'; end if;
  if p_action = 'create' then return competition.id; end if;

  if p_action = 'schedule' or p_action = 'bindings' then
    if p_action = 'schedule' and competition.status <> 'setup' then
      raise exception 'The published schedule is frozen.';
    end if;
    if jsonb_typeof(p_schedule) is distinct from 'array' or jsonb_array_length(p_schedule) <> 11
      or (select count(distinct game_key) from jsonb_to_recordset(p_schedule) as s(game_key text)) <> 11
      or exists (
        select 1 from jsonb_to_recordset(p_schedule) as s(game_key text, event_id text)
        left join public.bracket_games g on g.competition_id = competition.id and g.game_key = s.game_key
        where g.id is null or (s.event_id is not null and s.event_id !~ '^[0-9]+$')
      )
      or exists (
        select 1 from jsonb_to_recordset(p_schedule) as s(event_id text)
        where event_id is not null group by event_id having count(*) > 1
      ) then raise exception 'Supply all 11 game keys and use unique numeric ESPN event IDs.'; end if;

    if p_action = 'bindings' then
      if competition.status not in ('open', 'in_progress') then raise exception 'Use schedule setup before publishing.'; end if;
      if exists (
        select 1 from jsonb_to_recordset(p_schedule) as s(game_key text, event_id text)
        join public.bracket_games g on g.competition_id = competition.id and g.game_key = s.game_key
        where g.provider_event_id is not null and g.provider_event_id is distinct from s.event_id
      ) then raise exception 'Existing ESPN event bindings are protected.'; end if;
      update public.bracket_games g set provider_event_id = s.event_id, updated_at = clock_timestamp()
      from jsonb_to_recordset(p_schedule) as s(game_key text, event_id text)
      where g.competition_id = competition.id and g.game_key = s.game_key
        and g.status = 'scheduled' and g.provider_event_id is null and s.event_id is not null;
    else
      if exists (
        select 1 from jsonb_to_recordset(p_schedule) as s(kickoff text, site text)
        where kickoff is null or kickoff !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
          or coalesce(length(btrim(site)), 0) not between 1 and 120
      ) then raise exception 'Enter an offset-qualified kickoff and a host or bowl for every game.'; end if;
      update public.bracket_games g set scheduled_at = s.kickoff::timestamptz, lock_at = s.kickoff::timestamptz,
        metadata = g.metadata || jsonb_build_object('site', btrim(s.site)), provider_event_id = s.event_id,
        updated_at = clock_timestamp()
      from jsonb_to_recordset(p_schedule) as s(game_key text, kickoff text, site text, event_id text)
      where g.competition_id = competition.id and g.game_key = s.game_key;
      select min(scheduled_at), max(scheduled_at) into first_kickoff, last_kickoff
      from public.bracket_games where competition_id = competition.id;
      if first_kickoff <> deadline or exists (
        select 1 from public.bracket_games feeder join public.bracket_games next_game
          on feeder.id in (next_game.source_a_game_id, next_game.source_b_game_id)
        where next_game.competition_id = competition.id and feeder.scheduled_at >= next_game.scheduled_at
      ) then raise exception 'Use the approved first kickoff and schedule each feeder before its next game.'; end if;
      update public.bracket_competitions set starts_at = first_kickoff, ends_at = last_kickoff, updated_at = clock_timestamp()
      where id = competition.id;
    end if;
    return competition.id;
  end if;

  if p_action = 'contests' then
    if competition.status <> 'setup' then raise exception 'The official tournament has already been published.'; end if;
    foreach league_id_value in array approved_leagues loop
      perform 1 from public.leagues l join public.groups g on g.id = l.group_id
      where l.id = league_id_value and l.is_enabled and g.is_active
        and l.sport_key = 'bracket_challenge' and l.game_mode = 'standard' for share of l, g;
      if not found then raise exception 'An approved Bracket Challenge league is unavailable.'; end if;
      insert into public.bracket_contests (league_id, competition_id, status, lock_at,
        max_brackets_per_entrant, managed_entrants_allowed, rules_snapshot)
      values (league_id_value, competition.id, 'setup', deadline, 2, true, rules)
      on conflict (league_id, competition_id) do nothing;
    end loop;
    return competition.id;
  end if;

  if p_action is distinct from 'publish' then raise exception 'Unknown tournament action.'; end if;
  if competition.status = 'open' then return competition.id; end if;
  if competition.status <> 'setup' or clock_timestamp() < '2026-12-06T12:00:00-05:00'::timestamptz
    or clock_timestamp() >= deadline then raise exception 'Publication is available after the Selection Day announcement window opens and before first kickoff.'; end if;
  if (select count(*) from public.bracket_competition_teams where competition_id = competition.id and seed between 1 and 12) <> 12
    or (select count(*) from public.bracket_games where competition_id = competition.id
        and scheduled_at is not null and nullif(btrim(metadata->>'site'), '') is not null and status = 'scheduled') <> 11
    then raise exception 'Save all 12 official seeds and all 11 kickoff and bowl assignments first.'; end if;
  perform public.resolve_bracket_save_picks(competition.id, '{}'::jsonb, null, null);
  perform 1 from public.bracket_contests where competition_id = competition.id order by id for update;
  if (select count(*) from public.bracket_contests where competition_id = competition.id) <> 2
    or (select count(*) from public.bracket_contests c join public.leagues l on l.id = c.league_id
        join public.groups g on g.id = l.group_id
        where c.competition_id = competition.id and c.league_id = any(approved_leagues)
          and l.is_enabled and g.is_active and c.status = 'setup'
          and not public.bracket_effectively_locked(c, clock_timestamp())) <> 2
    then raise exception 'Both Group contests must be in setup and before their effective submission deadlines.'; end if;
  update public.bracket_competitions set status = 'open', updated_at = clock_timestamp() where id = competition.id;
  update public.bracket_contests set status = 'open', updated_at = clock_timestamp() where competition_id = competition.id;
  return competition.id;
end;
$$;

commit;
