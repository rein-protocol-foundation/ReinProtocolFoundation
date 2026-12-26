-- Run against a disposable migrated database. Both environment prefixes are local fixtures.
begin;
do $test$
declare
  prefix text;
  budgets text;
  client text;
  event uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  actor uuid := gen_random_uuid();
  old_revision uuid;
  saved integer;
  public_event jsonb;
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    budgets := prefix || 'event_budgets';
    if not (select relrowsecurity from pg_class where oid = budgets::regclass) then
      raise exception 'RLS disabled for %', budgets;
    end if;
    foreach client in array array['anon','authenticated'] loop
      if has_function_privilege(client, prefix || 'save_event_budget(uuid,uuid,uuid,integer,text)', 'EXECUTE')
        or has_table_privilege(client, budgets, 'SELECT,INSERT,UPDATE,DELETE')
        or has_any_column_privilege(client, budgets, 'SELECT,INSERT,UPDATE') then
        raise exception 'Unexpected client access to %', budgets;
      end if;
    end loop;
  end loop;

  insert into public.dev_events(id, slug, title, summary, format, timezone, external_registration_url, relationship)
    values (event, 'budget-zero', 'Zero', 'Fixture', 'online', 'UTC', 'https://example.invalid', 'Independent'),
           (other, 'budget-other', 'Other', 'Fixture', 'online', 'UTC', 'https://example.invalid', 'Independent');
  set local role service_role;
  if exists (select from public.dev_event_budgets where event_id in (event, other)) then
    raise exception 'Draft creation assigned a budget';
  end if;
  perform public.dev_save_event_budget(event, actor, null, 0, 'USD');
  perform public.dev_save_event_budget(other, actor, null, 100, 'USD');
  if not public.dev_save_event_budget(other, actor, null, 100, 'USD') then raise exception 'Retry failed'; end if;
  select amount_minor, revision into strict saved, old_revision from public.dev_event_budgets
    where event_id = other and currency = 'USD';
  if saved <> 100 then raise exception 'Budget changed on retry'; end if;
  if not public.dev_save_event_budget(other, actor, old_revision, 200, 'EUR') then raise exception 'Edit failed'; end if;
  if public.dev_save_event_budget(other, actor, old_revision, 10, 'USD')
    or public.dev_save_event_budget(other, actor, old_revision, null, null)
    or public.dev_save_event_budget(other, actor, null, 0, 'USD') then
    raise exception 'Stale edit, clear or first save succeeded';
  end if;
  select amount_minor into strict saved from public.dev_event_budgets where event_id = event and currency = 'USD';
  if saved <> 0 then raise exception 'Zero changed'; end if;
  begin
    update public.dev_event_budgets set amount_minor = -1 where event_id = other;
    raise exception 'Negative amount accepted';
  exception when check_violation then null;
  end;
  begin
    update public.dev_event_budgets set currency = 'US' where event_id = other;
    raise exception 'Invalid currency accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.prod_event_budgets values (event, 0, 'USD');
    raise exception 'Cross-environment write accepted';
  exception when foreign_key_violation then null;
  end;
  select revision into strict old_revision from public.dev_event_budgets where event_id = event;
  perform public.dev_save_event_budget(event, actor, old_revision, null, null);
  if public.dev_save_event_budget(event, actor, old_revision, 100, 'USD') then raise exception 'Stale resurrection'; end if;
  if exists (select from public.dev_event_budgets where event_id = event) then raise exception 'Clear failed'; end if;
  reset role;
  if (select count(*) from public.dev_admin_audit_log where actor_id = actor::text and entity_id in (event, other)
      and action in ('event.budget_saved','event.budget_cleared') and details = '{}'::jsonb) <> 4 then
    raise exception 'Missing, duplicated or sensitive audit entry';
  end if;
  -- Force only the audit step to fail. The outer transaction rolls this constraint back.
  alter table public.dev_admin_audit_log add constraint simulate_audit_failure
    check (action <> 'event.budget_saved') not valid;
  set local role service_role;
  begin
    perform public.dev_save_event_budget(event, actor, null, 1, 'USD');
    raise exception 'Missing audit did not abort save';
  exception when check_violation then null;
  end;
  reset role;
  if exists (select from public.dev_event_budgets where event_id = event) then raise exception 'Partial save'; end if;
  if (select publication_status from public.dev_events where id = other) <> 'draft' then
    raise exception 'Budget changed publication';
  end if;
  update public.dev_events set publication_status = 'published', published_at = now() where id = other;
  set local role anon;
  select to_jsonb(e) into strict public_event from public.dev_events e where e.id = other;
  if public_event ?| array['event_budgets', 'amount_minor', 'currency'] then
    raise exception 'Public event includes private fields';
  end if;
  begin
    perform * from public.dev_event_budgets where event_id = other;
    raise exception 'Anonymous read succeeded';
  exception when insufficient_privilege then null;
  end;
  reset role;
  select amount_minor into strict saved from public.dev_event_budgets where event_id = other and currency = 'EUR';
  if saved <> 200 then raise exception 'Edited budget was lost'; end if;
  delete from public.dev_events where id = other;
  if exists (select from public.dev_event_budgets where event_id = other) then raise exception 'Orphan budget'; end if;
end
$test$;
rollback;
