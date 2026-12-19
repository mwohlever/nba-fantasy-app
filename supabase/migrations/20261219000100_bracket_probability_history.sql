begin;

create table public.bracket_probability_result_events (
  id bigint generated always as identity primary key,
  competition_id bigint not null references public.bracket_competitions(id),
  observed_at timestamptz not null default clock_timestamp(),
  result_state jsonb not null
);
create index bracket_probability_events_competition on public.bracket_probability_result_events(competition_id,id desc);

create table public.bracket_probability_history (
  contest_id uuid not null references public.bracket_contests(id),
  event_id bigint not null references public.bracket_probability_result_events(id),
  recorded_at timestamptz not null default clock_timestamp(),
  rating_inputs jsonb,
  input_key text not null,
  model_version text,
  provenance text not null check (provenance in ('baseline','recorded','archived_ratings','rating_refresh')),
  metrics jsonb not null,
  primary key (contest_id,event_id,input_key)
);

alter table public.bracket_probability_result_events enable row level security;
alter table public.bracket_probability_history enable row level security;
revoke all on public.bracket_probability_result_events, public.bracket_probability_history from public, anon, authenticated, service_role;
grant select, insert on public.bracket_probability_history to service_role;
grant select on public.bracket_probability_result_events to service_role;

-- Serialize result observations and retain transitions, including A -> B -> A.
create function public.capture_bracket_probability_event(p_competition_id bigint)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_state jsonb;
  v_previous public.bracket_probability_result_events%rowtype;
  v_id bigint;
begin
  if not exists (select 1 from public.bracket_competitions where id=p_competition_id
    and sport_key='college_football' and format_key='cfp') then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('bracket-probability:' || p_competition_id, 0));
  select coalesce(jsonb_object_agg(game_key, jsonb_build_object('winner', winner_team_id,
    'score', metadata->'bracket_official_result', 'round', round_key, 'roundSize',
    (select count(*) from public.bracket_games r where r.competition_id=g.competition_id and r.round_key=g.round_key))), '{}'::jsonb)
    into v_state from public.bracket_games g where competition_id=p_competition_id
    and status='final' and winner_team_id is not null;
  select * into v_previous from public.bracket_probability_result_events
    where competition_id=p_competition_id order by id desc limit 1;
  if found and v_previous.result_state=v_state then return v_previous.id; end if;
  insert into public.bracket_probability_result_events(competition_id,result_state)
    values (p_competition_id,v_state) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.capture_bracket_probability_event(bigint) from public, anon, authenticated;
grant execute on function public.capture_bracket_probability_event(bigint) to service_role;

create function public.queue_bracket_probability_result() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.capture_bracket_probability_event(new.competition_id);
  return null;
end $$;
revoke all on function public.queue_bracket_probability_result() from public, anon, authenticated;

-- Deferred so a correction that invalidates descendants records the final
-- transaction state, rather than incompatible intermediate winner paths.
create constraint trigger queue_bracket_probability_result
after update on public.bracket_games deferrable initially deferred
for each row when (
  (old.status='final' or new.status='final') and
  (old.status is distinct from new.status or old.winner_team_id is distinct from new.winner_team_id
    or old.metadata->'bracket_official_result' is distinct from new.metadata->'bracket_official_result')
) execute function public.queue_bracket_probability_result();

-- Keep recently completed tournaments eligible for history recovery until their
-- most recent result is captured for every frozen, nonempty contest.
create function public.bracket_probability_history_pending(p_competition_id bigint)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.bracket_contests c
    join public.bracket_competitions t on t.id=c.competition_id
    where c.competition_id=p_competition_id and t.sport_key='college_football'
      and t.format_key='cfp' and t.instance_key not like 'test-%'
      and c.status <> 'setup'
      and exists (select 1 from public.bracket_entries e where e.contest_id=c.id and e.locked_at is not null)
      and not exists (
        select 1 from public.bracket_probability_history h
        where h.contest_id=c.id and h.event_id=(
          select max(id) from public.bracket_probability_result_events where competition_id=p_competition_id
        )
      )
  );
$$;
revoke all on function public.bracket_probability_history_pending(bigint) from public, anon, authenticated;
grant execute on function public.bracket_probability_history_pending(bigint) to service_role;

commit;
