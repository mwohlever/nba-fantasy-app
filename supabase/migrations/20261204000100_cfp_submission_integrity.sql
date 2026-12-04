begin;

-- Keep the existing 2026 placeholder and all its relationships. The official
-- bracket is a distinct competition shared by the launch Groups.
alter table public.bracket_competitions
  add column instance_key text not null default 'legacy';
alter table public.bracket_competitions
  drop constraint bracket_competitions_format_season_key,
  add unique (format_key, season, instance_key);

create function public.bracket_effectively_locked(
  contest public.bracket_contests, at_time timestamptz
) returns boolean language sql volatile set search_path = public as $$
  select contest.status in ('locked', 'in_progress', 'final')
    or coalesce(contest.lock_at <= at_time, false)
    or exists (
      select 1 from public.bracket_games game
      where game.competition_id = contest.competition_id
        and (game.scheduled_at <= at_time or game.status in ('in_progress', 'final'))
    );
$$;

create function public.protect_locked_bracket_contest()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'open' and old.status is distinct from new.status and exists (
    select 1 from public.bracket_competitions
    where id = new.competition_id and instance_key = 'official' and status <> 'open'
  ) then
    raise exception 'Stage and verify the official field before opening this contest.';
  end if;
  if public.bracket_effectively_locked(old, clock_timestamp()) then
    if new.status in ('setup', 'open') and new.status is distinct from old.status
      or new.lock_at is distinct from old.lock_at
      or new.rules_snapshot is distinct from old.rules_snapshot
      or new.rules_version is distinct from old.rules_version then
      raise exception 'The contest deadline and scoring are frozen.';
    end if;
  end if;
  return new;
end;
$$;

create trigger protect_locked_bracket_contest
before update on public.bracket_contests
for each row execute function public.protect_locked_bracket_contest();

create constraint trigger protect_locked_bracket_contest_at_commit
after update on public.bracket_contests deferrable initially deferred
for each row when (
  old.lock_at is distinct from new.lock_at or old.rules_snapshot is distinct from new.rules_snapshot
  or old.rules_version is distinct from new.rules_version
  or (old.status is distinct from new.status and new.status in ('open', 'setup'))
) execute function public.protect_locked_bracket_contest();

create function public.protect_published_bracket_game()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists (
    select 1 from public.bracket_competitions
    where id = old.competition_id and instance_key = 'official' and status <> 'setup'
  ) then
    raise exception 'Published bracket paths and lock times are frozen.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger protect_published_bracket_game
before update of competition_id, game_key, round_key, round_order, game_order, source_a_team_id,
  source_b_team_id, source_a_seed, source_b_seed, source_a_game_id, source_b_game_id, scheduled_at, lock_at
or delete on public.bracket_games
for each row execute function public.protect_published_bracket_game();

-- Freeze in contest -> entry order, matching the save transaction. Existing
-- immutable snapshot code still writes both the JSON and normalized picks.
alter function public.freeze_bracket_entry(bigint) rename to copy_bracket_entry_snapshot;
revoke all on function public.copy_bracket_entry_snapshot(bigint) from public, anon, authenticated, service_role;

create function public.freeze_bracket_entry(p_entry_id bigint, p_provider_started boolean default false)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  contest public.bracket_contests%rowtype;
begin
  select c.* into strict contest
  from public.bracket_contests c join public.bracket_entries e on e.contest_id = c.id
  where e.id = p_entry_id for update of c;
  if exists (select 1 from public.bracket_entries where id = p_entry_id and locked_at is not null) then
    return p_entry_id;
  end if;
  if not p_provider_started and not public.bracket_effectively_locked(contest, clock_timestamp()) then
    raise exception 'This contest has not locked.';
  end if;
  if contest.status in ('setup', 'open') then
    update public.bracket_contests set status = 'locked', updated_at = clock_timestamp()
    where id = contest.id;
  end if;
  return public.copy_bracket_entry_snapshot(p_entry_id);
end;
$$;

-- This is also called at transaction end by the deferred trigger.
create function public.assert_bracket_write_open(p_contest_id uuid, p_game_id bigint)
returns void language plpgsql set search_path = public as $$
declare
  contest public.bracket_contests%rowtype;
  checked_at timestamptz := clock_timestamp();
begin
  select * into strict contest from public.bracket_contests where id = p_contest_id;
  if public.bracket_effectively_locked(contest, checked_at) then
    raise exception 'This contest is locked and can no longer be edited.';
  end if;
  if contest.status <> 'open' then
    raise exception 'This contest is not open for picks.';
  end if;
  if p_game_id is not null and not exists (
    select 1 from public.bracket_games
    where id = p_game_id and competition_id = contest.competition_id
      and status = 'scheduled' and (lock_at is null or lock_at > checked_at)
  ) then
    raise exception 'This game is locked and can no longer be edited.';
  end if;
end;
$$;

-- Each API transaction saves one selected bracket. The context is scoped to
-- that transaction and the service role is the only client with RPC access.
create function public.check_bracket_save_at_commit()
returns trigger language plpgsql set search_path = public as $$
declare
  save_context jsonb := nullif(current_setting('bracket.save_context', true), '')::jsonb;
begin
  if save_context ->> 'master' = new.id::text then
    perform public.assert_bracket_write_open(
      (save_context ->> 'contest')::uuid, (save_context ->> 'game')::bigint
    );
    if exists (
      select 1 from public.bracket_entries entry
      join public.bracket_contests sibling on sibling.id = entry.contest_id
      where entry.master_bracket_id = new.id and entry.locked_at is null
        and sibling.id <> (save_context ->> 'contest')::uuid
        and public.bracket_effectively_locked(sibling, clock_timestamp())
    ) then
      raise exception 'Another Group contest just locked. Retry this save.';
    end if;
    perform public.assert_bracket_write_open((save_context ->> 'contest')::uuid, cleared.game_id::bigint)
    from jsonb_array_elements_text(save_context -> 'cleared') as cleared(game_id);
  end if;
  return null;
end;
$$;

create constraint trigger check_bracket_save_at_commit
after update on public.bracket_master_brackets deferrable initially deferred
for each row execute function public.check_bracket_save_at_commit();

-- Validate the persisted graph and picks in round order. When changing a
-- pick, only selections invalidated by that change disappear. The original
-- set is validated first, so unrelated preexisting corruption fails closed.
create function public.resolve_bracket_save_picks(
  p_competition_id bigint, p_picks jsonb, p_game_id bigint, p_team_id text
) returns jsonb language plpgsql set search_path = public as $$
declare
  game public.bracket_games%rowtype;
  rounds jsonb := '{}'::jsonb;
  resolved jsonb := '{}'::jsonb;
  team_a text;
  team_b text;
  picked text;
begin
  for game in select * from public.bracket_games where competition_id = p_competition_id
    order by round_order, game_order
  loop
    if (nullif(btrim(game.source_a_team_id), '') is null) = (game.source_a_game_id is null)
      or (nullif(btrim(game.source_b_team_id), '') is null) = (game.source_b_game_id is null)
      or (game.source_a_game_id is not null and
          coalesce((rounds ->> game.source_a_game_id::text)::integer, game.round_order) >= game.round_order)
      or (game.source_b_game_id is not null and
          coalesce((rounds ->> game.source_b_game_id::text)::integer, game.round_order) >= game.round_order) then
      raise exception 'Invalid bracket topology at game %.', game.game_key;
    end if;
    rounds := rounds || jsonb_build_object(game.id::text, game.round_order);
    team_a := coalesce(nullif(btrim(game.source_a_team_id), ''), resolved ->> game.source_a_game_id::text);
    team_b := coalesce(nullif(btrim(game.source_b_team_id), ''), resolved ->> game.source_b_game_id::text);
    picked := case when game.id = p_game_id then p_team_id else p_picks ->> game.id::text end;
    if picked is null then
      continue;
    end if;
    if picked is distinct from team_a and picked is distinct from team_b then
      if p_game_id is null or game.id = p_game_id then
        raise exception 'Team % is not eligible for bracket game %.', picked, game.game_key;
      end if;
    else
      resolved := resolved || jsonb_build_object(game.id::text, picked);
    end if;
  end loop;
  return resolved;
end;
$$;

create function public.save_bracket_contest_selection(
  p_user_id uuid, p_display_name text, p_contest_id uuid, p_entrant_id uuid,
  p_bracket_number integer, p_game_key text, p_team_id text, p_tiebreaker integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  contest public.bracket_contests%rowtype;
  entrant public.bracket_entrants%rowtype;
  master public.bracket_master_brackets%rowtype;
  target_game_id bigint;
  entry_id bigint;
  pending_entry record;
  original_picks jsonb;
  next_picks jsonb;
  result_picks jsonb;
  cleared_games jsonb;
begin
  select * into strict contest from public.bracket_contests where id = p_contest_id;
  -- Serialize with field edits, result transitions, and every Group sharing
  -- this master. Consistent row ordering keeps concurrent saves predictable.
  perform 1 from public.bracket_competitions where id = contest.competition_id for share;
  perform 1 from public.bracket_games where competition_id = contest.competition_id order by id for share;
  perform 1 from public.bracket_contests where competition_id = contest.competition_id order by id for update;
  select * into strict contest from public.bracket_contests where id = p_contest_id;

  perform 1 from public.leagues league
    join public.groups grp on grp.id = league.group_id
    join public.group_memberships member on member.group_id = grp.id
  where league.id = contest.league_id and league.is_enabled and league.sport_key = 'bracket_challenge'
    and league.game_mode = 'standard' and grp.is_active and member.user_id = p_user_id and member.is_active
  for share of league, grp, member;
  if not found then raise exception 'Active Group membership is required.'; end if;

  if p_bracket_number is null or p_bracket_number not between 1 and contest.max_brackets_per_entrant then
    raise exception 'Invalid bracket number for this contest.';
  end if;
  if p_tiebreaker is null then
    if nullif(btrim(p_team_id), '') is null then raise exception 'Select an eligible team.'; end if;
    select id into target_game_id from public.bracket_games
    where competition_id = contest.competition_id and game_key = p_game_key;
    if not found then raise exception 'Bracket game not found.'; end if;
  elsif p_game_key is not null or p_team_id is not null or p_tiebreaker not between 0 and 999 then
    raise exception 'Championship total must be a whole number from 0 to 999.';
  end if;
  perform public.assert_bracket_write_open(contest.id, target_game_id);

  if p_entrant_id is null then
    insert into public.bracket_entrants (entrant_kind, display_name, account_user_id)
    values ('account', p_display_name, p_user_id)
    on conflict (account_user_id) where account_user_id is not null do nothing;
  end if;
  select * into entrant from public.bracket_entrants
  where is_active and (
    (p_entrant_id is null and account_user_id = p_user_id)
    or (id = p_entrant_id and (account_user_id = p_user_id or managing_user_id = p_user_id))
  ) for share;
  if not found then raise exception 'You cannot manage this entrant.'; end if;
  if entrant.entrant_kind = 'managed' and not contest.managed_entrants_allowed then
    raise exception 'Managed entrants are not allowed in this contest.';
  end if;

  insert into public.bracket_master_brackets (competition_id, entrant_id, bracket_number)
  values (contest.competition_id, entrant.id, p_bracket_number)
  on conflict (competition_id, entrant_id, bracket_number) do nothing;
  select * into strict master from public.bracket_master_brackets
  where competition_id = contest.competition_id and entrant_id = entrant.id
    and bracket_number = p_bracket_number for update;
  select id into entry_id from public.bracket_entries
  where contest_id = contest.id and master_bracket_id = master.id;
  if exists (select 1 from public.bracket_entries where id = entry_id and (locked_at is not null or status in ('locked', 'final'))) then
    raise exception 'This contest entry is frozen.';
  end if;
  if entry_id is null and (
    select count(*) from public.bracket_entries where contest_id = contest.id and entrant_id = entrant.id
  ) >= contest.max_brackets_per_entrant then
    raise exception 'This entrant has reached the contest bracket limit.';
  end if;

  select coalesce(jsonb_object_agg(game_id, picked_team_id), '{}'::jsonb) into original_picks
  from public.bracket_master_picks where master_bracket_id = master.id;
  perform public.resolve_bracket_save_picks(contest.competition_id, original_picks, null, null);
  next_picks := original_picks;
  if target_game_id is not null then
    next_picks := public.resolve_bracket_save_picks(contest.competition_id, original_picks, target_game_id, p_team_id);
  end if;

  -- A Group can lock earlier than another Group using the same master.
  -- Snapshot already-locked siblings before writing anything to the master.
  for pending_entry in
    select e.id from public.bracket_entries e join public.bracket_contests sibling on sibling.id = e.contest_id
    where e.master_bracket_id = master.id and e.contest_id <> contest.id and e.locked_at is null
      and public.bracket_effectively_locked(sibling, clock_timestamp())
    order by e.id
  loop
    perform public.freeze_bracket_entry(pending_entry.id);
  end loop;

  -- If a sibling crosses its deadline after the snapshots above, abort this
  -- save and let a retry snapshot the prior picks before applying the edit.
  perform set_config('bracket.save_context', jsonb_build_object(
    'master', master.id, 'contest', contest.id, 'game', target_game_id,
    'cleared', coalesce((
      select jsonb_agg(prior.game_id) from jsonb_object_keys(original_picks) as prior(game_id)
      where not (next_picks ? prior.game_id)
    ), '[]'::jsonb)
  )::text, true);
  if target_game_id is not null then
    insert into public.bracket_master_picks (master_bracket_id, competition_id, game_id, picked_team_id)
    values (master.id, contest.competition_id, target_game_id, p_team_id)
    on conflict (master_bracket_id, game_id) do update
      set picked_team_id = excluded.picked_team_id, updated_at = clock_timestamp();
    delete from public.bracket_master_picks
    where master_bracket_id = master.id and not (next_picks ? game_id::text);
  end if;
  update public.bracket_master_brackets
  set tiebreaker_value = coalesce(p_tiebreaker, tiebreaker_value), updated_at = clock_timestamp()
  where id = master.id returning * into master;

  if entry_id is null then
    insert into public.bracket_entries (competition_id, league_id, entrant_id, contest_id, master_bracket_id, status)
    values (contest.competition_id, contest.league_id, entrant.id, contest.id, master.id, 'draft')
    returning id into entry_id;
  end if;
  select coalesce(jsonb_object_agg(game_key, next_picks -> id::text), '{}'::jsonb) into result_picks
  from public.bracket_games where competition_id = contest.competition_id and next_picks ? id::text;
  select coalesce(jsonb_agg(game_key order by round_order, game_order), '[]'::jsonb) into cleared_games
  from public.bracket_games
  where competition_id = contest.competition_id and original_picks ? id::text and not (next_picks ? id::text);

  return jsonb_build_object(
    'masterBracketId', master.id, 'bracketNumber', master.bracket_number,
    'entryId', entry_id, 'picks', result_picks, 'clearedGameIds', cleared_games,
    'tiebreakerValue', master.tiebreaker_value
  );
end;
$$;

-- The old deployment writes picks and predictions before invoking admission.
-- Fail those direct writes before any selection changes during the cutover.
-- The atomic save and the existing field-management RPC run as their owners.
create function public.require_bracket_save_rpc()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'Bracket selections must be saved through the atomic save RPC.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger require_bracket_save_rpc_for_picks
before insert or update or delete on public.bracket_master_picks
for each row execute function public.require_bracket_save_rpc();

create trigger require_bracket_save_rpc_for_prediction
before update of tiebreaker_value on public.bracket_master_brackets
for each row execute function public.require_bracket_save_rpc();

create trigger require_bracket_save_rpc_for_initial_prediction
before insert on public.bracket_master_brackets
for each row when (new.tiebreaker_value is not null)
execute function public.require_bracket_save_rpc();

revoke all on function public.admit_bracket_master_to_contest(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.freeze_bracket_entry(bigint, boolean),
  public.save_bracket_contest_selection(uuid, text, uuid, uuid, integer, text, text, integer),
  public.bracket_effectively_locked(public.bracket_contests, timestamptz),
  public.assert_bracket_write_open(uuid, bigint),
  public.resolve_bracket_save_picks(bigint, jsonb, bigint, text)
  from public, anon, authenticated;
grant execute on function public.freeze_bracket_entry(bigint, boolean),
  public.save_bracket_contest_selection(uuid, text, uuid, uuid, integer, text, text, integer),
  public.bracket_effectively_locked(public.bracket_contests, timestamptz),
  public.assert_bracket_write_open(uuid, bigint)
  to service_role;

commit;
