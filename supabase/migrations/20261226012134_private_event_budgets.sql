-- Published events are readable by the public. Keep optional planning data off
-- those rows even when the event is published. No row means no budget recorded.
do $migration$
declare
  prefix text;
  budgets text;
begin
  perform set_config('lock_timeout', '3s', true);
  foreach prefix in array array['dev_', 'prod_'] loop
    budgets := prefix || 'event_budgets';
    execute format($ddl$
      create table public.%I (
        event_id uuid primary key references public.%I(id) on delete cascade,
        amount_minor integer not null check (amount_minor >= 0),
        currency text not null check (currency ~ '^[A-Z]{3}$'),
        revision uuid not null default gen_random_uuid()
      )
    $ddl$, budgets, prefix || 'events');
    execute format('alter table public.%I enable row level security', budgets);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', budgets);
    execute format('grant select, insert, update, delete on public.%I to service_role', budgets);

    -- Compare the editor's revision and record the actor in the same transaction.
    -- The unique key also arbitrates two concurrent first saves.
    execute format($ddl$
      create function public.%1$I(p_event_id uuid, p_actor_id uuid, p_revision uuid,
        p_amount_minor integer, p_currency text)
      returns boolean language plpgsql security invoker set search_path = '' as $save$
      declare
        previous record;
      begin
        if p_actor_id is null or p_event_id is null or (p_amount_minor is null) <> (p_currency is null) then
          raise exception 'Invalid budget request';
        end if;
        select revision, amount_minor, currency into previous
          from public.%2$I where event_id = p_event_id for update;
        if previous.amount_minor is not distinct from p_amount_minor
          and previous.currency is not distinct from p_currency then
          return true; -- Retry or unchanged form. No new audit entry.
        end if;
        if previous.revision is distinct from p_revision then return false; end if;

        if p_amount_minor is null then
          delete from public.%2$I where event_id = p_event_id;
        elsif p_revision is null then
          insert into public.%2$I(event_id, amount_minor, currency)
            values (p_event_id, p_amount_minor, p_currency) on conflict (event_id) do nothing;
          if not found then return false; end if;
        else
          update public.%2$I set amount_minor = p_amount_minor, currency = p_currency,
            revision = gen_random_uuid() where event_id = p_event_id;
        end if;
        insert into public.%3$I(actor_type, actor_id, action, entity_type, entity_id)
          values ('admin', p_actor_id::text,
            case when p_amount_minor is null then 'event.budget_cleared' else 'event.budget_saved' end,
            'event', p_event_id);
        return true;
      end
      $save$
    $ddl$, prefix || 'save_event_budget', budgets, prefix || 'admin_audit_log');
    execute format('revoke all on function public.%I(uuid, uuid, uuid, integer, text) from public, anon, authenticated',
      prefix || 'save_event_budget');
    execute format('grant execute on function public.%I(uuid, uuid, uuid, integer, text) to service_role',
      prefix || 'save_event_budget');
  end loop;
end
$migration$;
