begin;

create function public.update_official_cfp_bindings(p_user_id uuid, p_changes jsonb, p_setup boolean default false)
returns bigint
language plpgsql security invoker set search_path = public
as $$
declare
  v_competition public.bracket_competitions%rowtype;
  v_lease_expires_at timestamptz;
  v_updated integer;
begin
  perform 1 from public.app_users
    where id = p_user_id and system_role = 'super_admin' and is_active for share;
  if not found then raise exception 'Super-admin access is required.'; end if;

  perform pg_advisory_xact_lock(20261204, 1);
  select * into strict v_competition from public.bracket_competitions
    where sport_key = 'college_football' and format_key = 'cfp' and season = 2026 and instance_key = 'official' for update;
  if not p_setup and v_competition.status not in ('open', 'in_progress') then
    raise exception 'Use schedule setup before publishing.';
  end if;

  if jsonb_typeof(p_changes) is distinct from 'array' then
    raise exception 'Provide a batch of ESPN event bindings.';
  end if;
  if jsonb_array_length(p_changes) not between 1 and 11
    or exists (
      select 1 from jsonb_to_recordset(p_changes) as s(game_key text, event_id text)
      where s.game_key is null or (s.event_id is null and not p_setup) or s.event_id !~ '^[1-9][0-9]*$'
    )
    or (select count(distinct game_key) <> count(*) or count(distinct event_id) <> count(event_id)
        from jsonb_to_recordset(p_changes) as s(game_key text, event_id text)) then
    raise exception 'Use unique game keys and numeric ESPN event IDs.';
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_changes) as s(game_key text, expected_event_id text)
    left join public.bracket_games g on g.competition_id = v_competition.id and g.game_key = s.game_key
    where g.id is null or g.provider_event_id is distinct from s.expected_event_id
  ) then
    raise exception 'A saved binding changed. Reload the tournament before trying again.';
  end if;

  if p_setup then
    return public.manage_official_cfp_2026(p_user_id, 'schedule', p_changes);
  end if;

  insert into public.bracket_sync_state (competition_id) values (v_competition.id) on conflict do nothing;
  select lease_expires_at into v_lease_expires_at from public.bracket_sync_state
    where competition_id = v_competition.id for update;
  if v_lease_expires_at > clock_timestamp() then
    raise exception 'A result sync is in progress. Try again when it finishes.';
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_changes) as s(game_key text, event_id text)
    join public.bracket_games g on g.competition_id = v_competition.id and g.provider_event_id = s.event_id
      and g.game_key <> s.game_key
  ) then
    raise exception 'An ESPN event is already bound to another game in this tournament.';
  end if;

  update public.bracket_games g set provider_event_id = s.event_id, updated_at = clock_timestamp()
    from jsonb_to_recordset(p_changes) as s(game_key text, event_id text)
    where g.competition_id = v_competition.id and g.game_key = s.game_key
      and g.status = 'scheduled' and g.winner_team_id is null
      and not (coalesce(g.metadata, '{}'::jsonb) ? 'bracket_official_result')
      and (g.provider_event_id is null or g.scheduled_at > clock_timestamp());
  get diagnostics v_updated = row_count;
  if v_updated <> jsonb_array_length(p_changes) then
    raise exception 'A game has started or has a result. A saved binding can only be replaced before kickoff.';
  end if;
  return v_competition.id;
end;
$$;

revoke all on function public.update_official_cfp_bindings(uuid, jsonb, boolean) from public, anon, authenticated, service_role;
grant execute on function public.update_official_cfp_bindings(uuid, jsonb, boolean) to service_role;

commit;
