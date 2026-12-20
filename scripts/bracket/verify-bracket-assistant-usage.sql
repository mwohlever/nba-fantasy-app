-- Read-only. All boolean columns should be true immediately after migration.
with objects as (
  select to_regclass('public.bracket_assistant_usage') as ledger,
    to_regprocedure('public.reserve_bracket_assistant_usage(uuid,uuid,uuid,text,bigint,bigint,bigint,integer,integer,integer)') as reserve_rpc,
    to_regprocedure('public.settle_bracket_assistant_usage(uuid,uuid,bigint,bigint,bigint,bigint,bigint,integer,text)') as settle_rpc
)
select ledger is not null as ledger_exists,
  coalesce((select relrowsecurity from pg_class where oid=ledger),false) as rls_enabled,
  reserve_rpc is not null and settle_rpc is not null as rpcs_exist,
  coalesce(has_function_privilege('service_role',reserve_rpc,'execute') and has_function_privilege('service_role',settle_rpc,'execute'),false) as service_can_reserve_and_settle,
  coalesce(not has_function_privilege('anon',reserve_rpc,'execute') and not has_function_privilege('authenticated',reserve_rpc,'execute')
    and not has_function_privilege('anon',settle_rpc,'execute') and not has_function_privilege('authenticated',settle_rpc,'execute'),false) as direct_user_rpcs_denied,
  coalesce(not has_table_privilege('anon',ledger,'select') and not has_table_privilege('authenticated',ledger,'select')
    and not has_table_privilege('service_role',ledger,'insert') and not has_table_privilege('service_role',ledger,'update')
    and not has_table_privilege('service_role',ledger,'delete'),false) as direct_ledger_writes_denied
from objects;

-- Expected zero before the first enabled question.
select count(*) as usage_rows from public.bracket_assistant_usage;
