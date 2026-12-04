begin;

create function public.seed_cfp_bracket_graph(p_competition_id bigint)
returns void language plpgsql set search_path = public as $$
declare game record;
begin
    for game in select * from (values
      ('r1-1', 'first_round', 1, 1, 8, 9, null, null),
      ('r1-2', 'first_round', 1, 2, 5, 12, null, null),
      ('r1-3', 'first_round', 1, 3, 7, 10, null, null),
      ('r1-4', 'first_round', 1, 4, 6, 11, null, null),
      ('qf-1', 'quarterfinal', 2, 1, 1, null, null, 'r1-1'),
      ('qf-2', 'quarterfinal', 2, 2, 4, null, null, 'r1-2'),
      ('qf-3', 'quarterfinal', 2, 3, 2, null, null, 'r1-3'),
      ('qf-4', 'quarterfinal', 2, 4, 3, null, null, 'r1-4'),
      ('sf-1', 'semifinal', 3, 1, null, null, 'qf-1', 'qf-2'),
      ('sf-2', 'semifinal', 3, 2, null, null, 'qf-3', 'qf-4'),
      ('champ', 'championship', 4, 1, null, null, 'sf-1', 'sf-2')
    ) as graph(game_key, round_key, round_order, game_order, seed_a, seed_b, feeder_a, feeder_b)
    order by round_order, game_order
    loop
      insert into public.bracket_games (competition_id, game_key, round_key, round_order, game_order,
        source_a_seed, source_b_seed, source_a_game_id, source_b_game_id)
      values (p_competition_id, game.game_key, game.round_key, game.round_order, game.game_order, game.seed_a, game.seed_b,
        (select id from public.bracket_games where competition_id = p_competition_id and game_key = game.feeder_a),
        (select id from public.bracket_games where competition_id = p_competition_id and game_key = game.feeder_b));
    end loop;
end;
$$;
revoke all on function public.seed_cfp_bracket_graph(bigint) from public, anon, authenticated, service_role;

-- Commissioning an existing tournament creates only a Group contest. A test
-- creates its own competition, graph and contest in the same transaction.
create function public.create_bracket_commissioner_contest(
  p_user_id uuid, p_league_id uuid, p_competition_id bigint, p_test_name text, p_lock_at timestamptz,
  p_max_brackets integer, p_managed_allowed boolean, p_round_points jsonb
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  competition public.bracket_competitions%rowtype;
  contest_id uuid;
  earliest_kickoff timestamptz;
  is_super_admin boolean;
begin
  select u.system_role = 'super_admin' into is_super_admin from public.app_users u where u.id = p_user_id for share;
  perform 1 from public.leagues l join public.groups g on g.id = l.group_id
    join public.group_memberships m on m.group_id = g.id
  where l.id = p_league_id and l.sport_key = 'bracket_challenge' and l.game_mode = 'standard'
    and l.is_enabled and g.is_active and m.user_id = p_user_id and m.is_active
    and (m.role = 'admin' or is_super_admin) for share of l, g, m;
  if not found then raise exception 'Bracket Challenge commissioner access is required.'; end if;
  if p_test_name is not null and is_super_admin is not true then
    raise exception 'Super-admin access is required to create test tournaments.';
  end if;

  if p_lock_at is null or p_lock_at <= clock_timestamp() then
    raise exception 'Choose a future contest deadline.';
  end if;
  if p_max_brackets is null or p_max_brackets not between 1 and 100 or p_managed_allowed is null
    or jsonb_typeof(p_round_points) is distinct from 'object' then
    raise exception 'Invalid contest settings.';
  end if;

  if p_test_name is not null then
    if p_competition_id is not null or length(btrim(p_test_name)) not between 1 and 80 then
      raise exception 'Enter a test name from 1 to 80 characters.';
    end if;
    insert into public.bracket_competitions
      (sport_key, format_key, season, instance_key, name, status, provider, metadata)
    values ('college_football', 'cfp', extract(year from clock_timestamp() at time zone 'America/New_York')::integer,
      'test-' || gen_random_uuid(), 'Test: ' || btrim(p_test_name), 'setup', 'espn', '{"fieldStatus":"test"}')
    returning * into competition;

    perform public.seed_cfp_bracket_graph(competition.id);
  else
    select * into competition from public.bracket_competitions where id = p_competition_id for share;
    if not found or competition.status <> 'open' or competition.instance_key like 'test-%'
      or competition.metadata->>'fieldStatus' = 'placeholder'
      or (competition.format_key = 'cfp' and competition.season = 2026 and competition.instance_key = 'official'
        and p_league_id not in ('48c15f73-7f52-416c-8153-21d82b38e3f4','0d0688ee-7f06-4140-a47a-46b9280c6b2b')) then
      raise exception 'This tournament is unavailable for this Group.';
    end if;
    perform 1 from public.bracket_games where competition_id = competition.id order by id for share;
    select min(scheduled_at) into earliest_kickoff from public.bracket_games where competition_id = competition.id;
    if p_lock_at > earliest_kickoff or exists (
      select 1 from public.bracket_games where competition_id = competition.id and status <> 'scheduled'
    ) then raise exception 'The deadline must be at or before the first game, before play begins.'; end if;
    perform public.resolve_bracket_save_picks(competition.id, '{}'::jsonb, null, null);
  end if;

  if not exists (select 1 from public.bracket_games where competition_id = competition.id)
    or exists (
      select distinct round_key from public.bracket_games where competition_id = competition.id
      except select jsonb_object_keys(p_round_points)
    ) or exists (
      select 1 from jsonb_each(p_round_points) point where point.value::text !~ '^[0-9]+$'
        or not exists (select 1 from public.bracket_games where competition_id = competition.id and round_key = point.key)
    ) then raise exception 'Enter non-negative whole points for every round.'; end if;

  insert into public.bracket_contests (league_id, competition_id, status, lock_at,
    max_brackets_per_entrant, managed_entrants_allowed, rules_snapshot)
  values (p_league_id, competition.id, 'setup', p_lock_at, p_max_brackets, p_managed_allowed,
    jsonb_build_object('scoring', jsonb_build_object('roundPoints', p_round_points)) ||
      case when competition.format_key = 'cfp' then '{"tiebreaker":"closest_championship_total"}'::jsonb else '{}'::jsonb end)
  on conflict (league_id, competition_id) do nothing returning id into contest_id;
  if contest_id is null then raise exception 'Your Group already has a contest for this tournament.'; end if;
  return contest_id;
end;
$$;

revoke all on function public.create_bracket_commissioner_contest(uuid,uuid,bigint,text,timestamptz,integer,boolean,jsonb)
  from public, anon, authenticated;
grant execute on function public.create_bracket_commissioner_contest(uuid,uuid,bigint,text,timestamptz,integer,boolean,jsonb) to service_role;

create function public.open_bracket_test_field()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'open' and (old.status = 'setup' or new.lock_at is distinct from old.lock_at) and exists (
    select 1 from public.bracket_competitions where id = new.competition_id and instance_key like 'test-%'
  ) then
    perform 1 from public.bracket_competitions where id = new.competition_id for update;
    if new.lock_at is null or new.lock_at <= clock_timestamp() then
      raise exception 'Choose a future deadline before opening the test.';
    end if;
    if (select count(*) from public.bracket_competition_teams where competition_id = new.competition_id) <> 12 then
      raise exception 'Save all 12 test seeds before opening the contest.';
    end if;
    perform public.resolve_bracket_save_picks(new.competition_id, '{}'::jsonb, null, null);
    update public.bracket_competitions set status = 'open', starts_at = new.lock_at,
      ends_at = new.lock_at + interval '1 day' where id = new.competition_id;
  end if;
  return new;
end;
$$;

create trigger open_bracket_test_field before update of status, lock_at on public.bracket_contests
for each row execute function public.open_bracket_test_field();

-- A Group commissioner must not irreversibly lock a staged pilot contest.
-- The shared publisher changes the competition status before opening both.
create function public.protect_staged_official_cfp_contest()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists (
    select 1 from public.bracket_competitions where id = old.competition_id
      and format_key = 'cfp' and season = 2026 and instance_key = 'official' and status = 'setup'
  ) then raise exception 'The staged official CFP settings are managed in the super-admin setup.'; end if;
  return new;
end;
$$;
create trigger protect_staged_official_cfp_contest before update on public.bracket_contests
for each row execute function public.protect_staged_official_cfp_contest();

-- 2026–27 pilot. Staging, league contests and publication are explicit steps.
-- Group commissioners cannot change the shared tournament.
create function public.manage_official_cfp_2026(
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
          and l.is_enabled and g.is_active and c.status = 'setup' and c.lock_at = deadline
          and c.max_brackets_per_entrant = 2 and c.managed_entrants_allowed and c.rules_snapshot = rules) <> 2
    then raise exception 'Both Group contests must be in setup with the approved CFP settings.'; end if;
  update public.bracket_competitions set status = 'open', updated_at = clock_timestamp() where id = competition.id;
  update public.bracket_contests set status = 'open', updated_at = clock_timestamp() where competition_id = competition.id;
  return competition.id;
end;
$$;

revoke all on function public.manage_official_cfp_2026(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.manage_official_cfp_2026(uuid,text,jsonb) to service_role;

commit;
