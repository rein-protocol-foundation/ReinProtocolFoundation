-- Published events are readable by the public. Keep optional planning data off
-- those rows even when the event is published. No row means no budget recorded.
do $migration$
declare
  prefix text;
  budgets text;
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    budgets := prefix || 'event_budgets';
    execute format($ddl$
      create table public.%I (
        event_id uuid primary key references public.%I(id) on delete cascade,
        amount_minor integer not null check (amount_minor >= 0),
        currency text not null check (currency ~ '^[A-Z]{3}$')
      )
    $ddl$, budgets, prefix || 'events');
    execute format('alter table public.%I enable row level security', budgets);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', budgets);
    execute format('grant select, insert, update, delete on public.%I to service_role', budgets);
  end loop;
end
$migration$;
