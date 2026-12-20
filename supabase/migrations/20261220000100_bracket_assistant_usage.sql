begin;

-- Operational metadata only. Keep usage records independent of contest or user deletion.
create table public.bracket_assistant_usage (
  request_id uuid primary key,
  user_id uuid not null,
  contest_id uuid not null,
  competition_id bigint not null,
  model text not null,
  reserved_micros bigint not null check (reserved_micros > 0),
  charged_micros bigint not null check (charged_micros >= 0 and charged_micros <= reserved_micros),
  reported_micros bigint check (reported_micros >= 0 and reported_micros <= charged_micros),
  input_tokens bigint check (input_tokens >= 0),
  output_tokens bigint check (output_tokens >= 0),
  count_tokens bigint check (count_tokens >= 0),
  model_calls integer check (model_calls between 0 and 4),
  created_at timestamptz not null,
  lease_until timestamptz not null,
  settled_at timestamptz,
  outcome text not null default 'reserved' check (outcome in ('reserved', 'completed', 'failed', 'uncertain'))
);
create index bracket_assistant_usage_user_time on public.bracket_assistant_usage(user_id, created_at desc);
create index bracket_assistant_usage_competition on public.bracket_assistant_usage(competition_id);
create index bracket_assistant_usage_month on public.bracket_assistant_usage(created_at);
alter table public.bracket_assistant_usage enable row level security;
revoke all on public.bracket_assistant_usage from public, anon, authenticated, service_role;
grant select on public.bracket_assistant_usage to service_role;

-- One global transaction lock makes both spending caps and concurrent rate checks atomic.
-- A reservation is charged immediately. Expired leases release only concurrency, never money.
create function public.reserve_bracket_assistant_usage(
  p_request_id uuid, p_user_id uuid, p_contest_id uuid, p_model text,
  p_reserve_micros bigint, p_tournament_cap bigint, p_monthly_cap bigint,
  p_minute_limit integer, p_day_limit integer, p_tournament_limit integer
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_now timestamptz;
  v_month timestamptz;
  v_competition bigint;
begin
  if p_request_id is null or p_user_id is null or p_contest_id is null or p_model is null
    or length(p_model) not between 1 and 100
    or p_reserve_micros is null or p_reserve_micros <= 0
    or p_tournament_cap is null or p_tournament_cap not between 1 and 3000000
    or p_monthly_cap is null or p_monthly_cap not between 1 and 5000000
    or p_minute_limit is null or p_minute_limit not between 1 and 5
    or p_day_limit is null or p_day_limit not between 1 and 20
    or p_tournament_limit is null or p_tournament_limit not between 1 and 1000 then
    return jsonb_build_object('status','invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bracket-assistant-usage-v1', 0));
  v_now := clock_timestamp();
  v_month := date_trunc('month', v_now at time zone 'UTC') at time zone 'UTC';
  -- Avoid attributing an in-flight reservation to the prior month.
  if v_now + interval '90 seconds' >= ((v_month at time zone 'UTC' + interval '1 month') at time zone 'UTC') then
    return jsonb_build_object('status','retry_later');
  end if;
  select competition_id into v_competition from public.bracket_contests where id=p_contest_id and status <> 'setup';
  if not found then return jsonb_build_object('status','invalid'); end if;
  if exists (select 1 from public.bracket_assistant_usage where request_id=p_request_id) then
    return jsonb_build_object('status','duplicate');
  end if;
  if exists (select 1 from public.bracket_assistant_usage where user_id=p_user_id and settled_at is null and lease_until>v_now) then
    return jsonb_build_object('status','busy');
  end if;
  if (select count(*) from public.bracket_assistant_usage where user_id=p_user_id and created_at>v_now-interval '1 minute') >= p_minute_limit
    or (select count(*) from public.bracket_assistant_usage where user_id=p_user_id and created_at>v_now-interval '24 hours') >= p_day_limit
    or (select count(*) from public.bracket_assistant_usage where competition_id=v_competition) >= p_tournament_limit then
    return jsonb_build_object('status','rate_limit');
  end if;
  if (select coalesce(sum(charged_micros),0) from public.bracket_assistant_usage where competition_id=v_competition) + p_reserve_micros > p_tournament_cap
    or (select coalesce(sum(charged_micros),0) from public.bracket_assistant_usage where created_at>=v_month) + p_reserve_micros > p_monthly_cap then
    return jsonb_build_object('status','budget_limit');
  end if;
  insert into public.bracket_assistant_usage(request_id,user_id,contest_id,competition_id,model,reserved_micros,charged_micros,created_at,lease_until)
    values(p_request_id,p_user_id,p_contest_id,v_competition,p_model,p_reserve_micros,p_reserve_micros,v_now,v_now+interval '90 seconds');
  return jsonb_build_object('status','reserved','lease_until',v_now+interval '90 seconds');
end $$;

-- Idempotent reconciliation. Uncertain outcomes retain the full reservation; the ledger
-- can only be reduced when the trusted caller has accounted for all attempted requests.
create function public.settle_bracket_assistant_usage(
  p_request_id uuid, p_user_id uuid, p_charged_micros bigint, p_reported_micros bigint,
  p_input_tokens bigint, p_output_tokens bigint, p_count_tokens bigint, p_model_calls integer, p_outcome text
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_row public.bracket_assistant_usage%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('bracket-assistant-usage-v1', 0));
  select * into v_row from public.bracket_assistant_usage where request_id=p_request_id and user_id=p_user_id;
  if not found or p_outcome is null or p_outcome not in ('completed','failed','uncertain')
    or p_charged_micros is null or p_charged_micros<0 or p_charged_micros>v_row.reserved_micros
    or p_reported_micros is null or p_reported_micros<0 or p_reported_micros>p_charged_micros
    or p_input_tokens is null or p_input_tokens<0 or p_output_tokens is null or p_output_tokens<0
    or p_count_tokens is null or p_count_tokens<0 or p_model_calls is null or p_model_calls not between 0 and 4
    or (p_outcome='uncertain' and p_charged_micros<>v_row.reserved_micros) then return false; end if;
  if v_row.settled_at is not null then
    return v_row.charged_micros=p_charged_micros and v_row.reported_micros=p_reported_micros
      and v_row.input_tokens=p_input_tokens and v_row.output_tokens=p_output_tokens
      and v_row.count_tokens=p_count_tokens and v_row.model_calls=p_model_calls and v_row.outcome=p_outcome;
  end if;
  update public.bracket_assistant_usage set charged_micros=p_charged_micros, reported_micros=p_reported_micros,
    input_tokens=p_input_tokens, output_tokens=p_output_tokens, count_tokens=p_count_tokens, model_calls=p_model_calls,
    outcome=p_outcome, settled_at=clock_timestamp() where request_id=p_request_id;
  return true;
end $$;
revoke all on function public.reserve_bracket_assistant_usage(uuid,uuid,uuid,text,bigint,bigint,bigint,integer,integer,integer) from public, anon, authenticated;
revoke all on function public.settle_bracket_assistant_usage(uuid,uuid,bigint,bigint,bigint,bigint,bigint,integer,text) from public, anon, authenticated;
grant execute on function public.reserve_bracket_assistant_usage(uuid,uuid,uuid,text,bigint,bigint,bigint,integer,integer,integer) to service_role;
grant execute on function public.settle_bracket_assistant_usage(uuid,uuid,bigint,bigint,bigint,bigint,bigint,integer,text) to service_role;
commit;
