-- Reviewed operator template for Supabase SQL Editor. Fill the official teams
-- and schedule arrays. Both approved Group contests are preconfigured. Run in setup,
-- verify the returned rows, then rerun the exact payload with publish = true.
begin;

do $$
declare
  official_teams jsonb := '[]'; -- [{ "seed": 1, "team_id": "ESPN ID", "name": "Official name" }]
  official_schedule jsonb := '[]'; -- [{ "game_key": "r1-1", "kickoff": "ISO with offset", "site": "Host or bowl", "event_id": null }]
  launch_contests constant uuid[] := array[
    '48c15f73-7f52-416c-8153-21d82b38e3f4'::uuid, -- 111
    '0d0688ee-7f06-4140-a47a-46b9280c6b2b'::uuid  -- Test Group
  ];
  approved_deadline constant timestamptz := '2026-12-19T01:00:00Z';
  approved_limit constant integer := 2;
  approved_managed constant boolean := true;
  approved_rules constant jsonb := '{
    "scoring": {"roundPoints": {"first_round": 10, "quarterfinal": 20, "semifinal": 40, "championship": 80}},
    "tiebreaker": "closest_championship_total"
  }';
  publish boolean := false;
  competition_id_value bigint;
  topology_game record;
  launch_league_id uuid;
  stored_contest public.bracket_contests%rowtype;
  kickoff_start timestamptz;
  kickoff_end timestamptz;
  staged_competition boolean;
begin
  perform pg_advisory_xact_lock(20261204, 1);
  if jsonb_array_length(official_teams) <> 12 or jsonb_array_length(official_schedule) <> 11 then
    raise exception 'Supply the official 12 seeds, all 11 kickoff assignments, and approved Group contests.';
  end if;
  if (select count(distinct seed) from jsonb_to_recordset(official_teams) as t(seed integer)) <> 12
    or (select count(distinct nullif(btrim(team_id), '')) from jsonb_to_recordset(official_teams) as t(team_id text)) <> 12
    or exists (
      select 1 from jsonb_to_recordset(official_teams) as t(seed integer, team_id text, name text)
      where seed not between 1 and 12 or nullif(btrim(name), '') is null or team_id !~ '^[0-9]+$'
    ) then
    raise exception 'Supply unique ESPN IDs and names for seeds 1 through 12.';
  end if;
  if (select count(distinct game_key) from jsonb_to_recordset(official_schedule) as s(game_key text)) <> 11
    or exists (
      select 1 from jsonb_to_recordset(official_schedule) as s(game_key text, kickoff text, site text)
      where kickoff is null or kickoff !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' or nullif(btrim(site), '') is null
    )
    or exists (
      select 1 from jsonb_to_recordset(official_schedule) as s(event_id text)
      where event_id is not null group by event_id having count(*) > 1 or event_id !~ '^[0-9]+$'
    ) then
    raise exception 'Supply unique game keys, sites, offset-qualified kickoffs, and unique ESPN event IDs where available.';
  end if;
  select min(kickoff::timestamptz), max(kickoff::timestamptz) into kickoff_start, kickoff_end
  from jsonb_to_recordset(official_schedule) as s(kickoff text);
  if approved_deadline <= clock_timestamp() or approved_deadline > kickoff_start then
    raise exception 'The approved deadline must be in the future and at or before the first kickoff.';
  end if;

  insert into public.bracket_competitions (
    sport_key, format_key, season, instance_key, name, status, provider, starts_at, ends_at, metadata
  ) values (
    'college_football', 'cfp', 2026, 'official', '2026–27 College Football Playoff', 'setup',
    'espn', kickoff_start, kickoff_end, '{"topology":"12-team-cfp","fieldStatus":"official","teamCount":12,"gameCount":11}'
  ) on conflict (format_key, season, instance_key) do nothing returning id into competition_id_value;
  staged_competition := found;
  if not staged_competition then
    select id into strict competition_id_value from public.bracket_competitions
    where format_key = 'cfp' and season = 2026 and instance_key = 'official'
      and starts_at = kickoff_start and ends_at = kickoff_end and status in ('setup', 'open')
    for update;
  end if;

  if staged_competition then
    insert into public.bracket_competition_teams (competition_id, seed, provider, provider_team_id, display_name, abbreviation, logo_url)
    select competition_id_value, seed, 'espn', team_id, name, abbreviation, logo_url
    from jsonb_to_recordset(official_teams) as t(seed integer, team_id text, name text, abbreviation text, logo_url text);
  end if;
  if exists (
    select 1 from jsonb_to_recordset(official_teams) as incoming(seed integer, team_id text, name text)
    left join public.bracket_competition_teams stored on stored.competition_id = competition_id_value and stored.seed = incoming.seed
    where stored.provider_team_id is distinct from incoming.team_id or stored.display_name is distinct from incoming.name
  ) then raise exception 'Stored official field differs. Review before making corrections.'; end if;

  for topology_game in
    select graph.*, schedule.kickoff::timestamptz as kickoff_at, schedule.site, schedule.event_id
    from (values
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
    left join jsonb_to_recordset(official_schedule) as schedule(game_key text, kickoff text, site text, event_id text)
      using (game_key)
    order by round_order, game_order
  loop
    if topology_game.kickoff_at is null then raise exception 'Missing schedule for %.', topology_game.game_key; end if;
    if staged_competition then
      insert into public.bracket_games (
        competition_id, game_key, round_key, round_order, game_order, source_a_seed, source_b_seed,
        source_a_team_id, source_b_team_id, source_a_game_id, source_b_game_id,
        scheduled_at, lock_at, provider_event_id, metadata
      ) values (
        competition_id_value, topology_game.game_key, topology_game.round_key, topology_game.round_order, topology_game.game_order,
        topology_game.seed_a, topology_game.seed_b,
        (select provider_team_id from public.bracket_competition_teams where competition_id = competition_id_value and seed = topology_game.seed_a),
        (select provider_team_id from public.bracket_competition_teams where competition_id = competition_id_value and seed = topology_game.seed_b),
        (select id from public.bracket_games where competition_id = competition_id_value and game_key = topology_game.feeder_a),
        (select id from public.bracket_games where competition_id = competition_id_value and game_key = topology_game.feeder_b),
        topology_game.kickoff_at, topology_game.kickoff_at, topology_game.event_id, jsonb_build_object('site', topology_game.site)
      );
    end if;
    if not exists (
      select 1 from public.bracket_games game
      where game.competition_id = competition_id_value and game.game_key = topology_game.game_key
        and game.round_key = topology_game.round_key and game.round_order = topology_game.round_order
        and game.game_order = topology_game.game_order
        and game.source_a_seed is not distinct from topology_game.seed_a
        and game.source_b_seed is not distinct from topology_game.seed_b
        and game.source_a_game_id is not distinct from (select id from public.bracket_games where competition_id = competition_id_value and game_key = topology_game.feeder_a)
        and game.source_b_game_id is not distinct from (select id from public.bracket_games where competition_id = competition_id_value and game_key = topology_game.feeder_b)
        and game.source_a_team_id is not distinct from (select provider_team_id from public.bracket_competition_teams where competition_id = competition_id_value and seed = topology_game.seed_a)
        and game.source_b_team_id is not distinct from (select provider_team_id from public.bracket_competition_teams where competition_id = competition_id_value and seed = topology_game.seed_b)
        and game.scheduled_at = topology_game.kickoff_at and game.lock_at = topology_game.kickoff_at
        and game.metadata ->> 'site' = topology_game.site
        and (topology_game.event_id is null or game.provider_event_id = topology_game.event_id)
    ) then raise exception 'Stored official schedule differs at %.', topology_game.game_key; end if;
  end loop;
  perform public.resolve_bracket_save_picks(competition_id_value, '{}'::jsonb, null, null);

  if publish then
    update public.bracket_competitions set status = 'open', updated_at = clock_timestamp()
    where id = competition_id_value and status = 'setup';
  end if;
  foreach launch_league_id in array launch_contests
  loop
    if not exists (
      select 1 from public.leagues l join public.groups g on g.id = l.group_id
      where l.id = launch_league_id and l.sport_key = 'bracket_challenge'
        and l.game_mode = 'standard' and l.is_enabled and g.is_active
        and not exists (
          select 1 from public.bracket_contests prior join public.bracket_competitions competition on competition.id = prior.competition_id
          where prior.league_id = l.id and competition.format_key = 'cfp' and competition.season = 2026
            and competition.id <> competition_id_value
            and not (competition.instance_key = 'legacy' and competition.metadata ->> 'fieldStatus' is not distinct from 'placeholder')
        )
    ) then raise exception 'Launch league % is unavailable or already uses a different non-placeholder 2026 CFP competition.', launch_league_id; end if;

    insert into public.bracket_contests (
      league_id, competition_id, status, lock_at, max_brackets_per_entrant, managed_entrants_allowed, rules_snapshot
    ) values (
      launch_league_id, competition_id_value, 'setup', approved_deadline,
      approved_limit, approved_managed, approved_rules
    ) on conflict (league_id, competition_id) do nothing;
    select * into strict stored_contest from public.bracket_contests
    where league_id = launch_league_id and competition_id = competition_id_value for update;
    if stored_contest.status not in ('open', 'setup') or stored_contest.lock_at is distinct from approved_deadline
      or stored_contest.max_brackets_per_entrant <> approved_limit
      or stored_contest.managed_entrants_allowed <> approved_managed
      or stored_contest.rules_snapshot is distinct from approved_rules
    then raise exception 'Stored contest settings differ for %.', launch_league_id; end if;
    if publish and stored_contest.status = 'setup' then
      update public.bracket_contests set status = 'open', updated_at = clock_timestamp() where id = stored_contest.id;
    end if;
  end loop;
end;
$$;

select competition.id, competition.status, game.game_key, game.scheduled_at at time zone 'America/New_York' as kickoff_eastern,
  game.metadata ->> 'site' as site, game.source_a_seed, game.source_b_seed, game.provider_event_id
from public.bracket_competitions competition join public.bracket_games game on game.competition_id = competition.id
where competition.format_key = 'cfp' and competition.season = 2026 and competition.instance_key = 'official'
order by game.round_order, game.game_order;

select contest.id, contest.league_id, contest.status, contest.lock_at at time zone 'America/New_York' as deadline_eastern,
  contest.rules_snapshot, contest.max_brackets_per_entrant, contest.managed_entrants_allowed
from public.bracket_contests contest join public.bracket_competitions competition on competition.id = contest.competition_id
where competition.format_key = 'cfp' and competition.season = 2026 and competition.instance_key = 'official';

commit;
