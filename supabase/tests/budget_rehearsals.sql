-- Disposable database only. No enrollment survives this file.
begin;
do $acl$
declare prefix text; principal text; relation text;
begin
  foreach prefix in array array['dev_','prod_'] loop
    foreach principal in array array['anon','authenticated','service_role'] loop
      if has_schema_privilege(principal,'budget_rehearsal','usage,create')
        or has_function_privilege(principal,prefix||'budget_rehearsal(uuid,text,uuid,integer,integer,integer[],integer,integer,integer,text)',
          'execute') <> (principal='service_role') then raise exception 'unexpected access'; end if;
      foreach relation in array array['permit','snapshot','receipt','review'] loop
        if has_table_privilege(principal,'budget_rehearsal.'||prefix||relation,'select,insert,update,delete')
          or has_any_column_privilege(principal,'budget_rehearsal.'||prefix||relation,'select,insert,update')
          or not (select relrowsecurity from pg_class where oid=('budget_rehearsal.'||prefix||relation)::regclass)
          then raise exception 'private relation exposed'; end if;
      end loop;
    end loop;
  end loop;
end $acl$;

insert into auth.users(id) values ('73000000-0000-4000-8000-000000000001'),('73000000-0000-4000-8000-000000000002');
insert into dev_admin_users(user_id,email) values
  ('73000000-0000-4000-8000-000000000001','sim@example.invalid'),
  ('73000000-0000-4000-8000-000000000002','other@example.invalid');
insert into budget_rehearsal.dev_permit(id,admin_id,approval_reference,valid_until)
  values ('73000000-0000-4000-8000-000000000003','73000000-0000-4000-8000-000000000001',
          'synthetic test',clock_timestamp()+interval '1 hour');
-- Race fixture boundary.
set local role service_role;
do $test$
declare
  actor uuid := '73000000-0000-4000-8000-000000000001';
  other uuid := '73000000-0000-4000-8000-000000000002';
  permit uuid := '73000000-0000-4000-8000-000000000003';
  reviewer text := 'mac_mini_codex_for_admin';
  v jsonb;
begin
  if prod_budget_rehearsal(actor,'view') is not null or dev_budget_rehearsal(other,'view') is not null
    or dev_budget_rehearsal(actor,'open',other,0,100,array[10,10]) is not null
    or dev_budget_rehearsal(other,'open',permit,0,100,array[10,10]) is not null
    or dev_budget_rehearsal(actor,'pay',permit,0) is not null then raise exception 'permit bypass'; end if;
  begin
    perform dev_budget_rehearsal(actor,'open',permit,0,100,array[10,-1]);
    raise exception 'negative accepted';
  exception when check_violation then null; end;
  if dev_budget_rehearsal(actor,'open',permit,0,100,array[100,1,0]) is null then raise exception 'open'; end if;
  if dev_budget_rehearsal(actor,'open',permit,0,100,array[10,10]) is not null
    or dev_budget_rehearsal(actor,'open',permit,1,100,array[10,10]) is not null
    or dev_budget_rehearsal(actor,'reserve',permit,1,p_slot=>4) is not null
    or dev_budget_rehearsal(actor,'reserve',permit,1,p_slot=>1,p_available=>200) is not null
    or dev_budget_rehearsal(actor,'review',permit,1,p_held=>0,p_manual=>0,p_operator=>reviewer) is not null
    then raise exception 'invalid transition'; end if;
  for i in 1..3 loop
    if dev_budget_rehearsal(actor,'reserve',permit,1,p_slot=>i) is null then raise exception 'reserve'; end if;
  end loop;
  v := dev_budget_rehearsal(actor,'view');
  if v->'rounds' is distinct from '[
    {"slot":1,"requested":100,"held":100,"outcome":"reserved"},
    {"slot":2,"requested":1,"held":0,"outcome":"manual_review"},
    {"slot":3,"requested":0,"held":0,"outcome":"no_funding_required"}]'::jsonb
    then raise exception 'wrong receipts'; end if;
  if dev_budget_rehearsal(actor,'review',permit,1,p_held=>99,p_manual=>1,p_operator=>reviewer) is not null
    or dev_budget_rehearsal(actor,'review',permit,1,p_held=>100,p_manual=>0,p_operator=>reviewer) is not null
    or dev_budget_rehearsal(actor,'review',permit,1,p_held=>100,p_manual=>1) is not null
    or dev_budget_rehearsal(actor,'open',permit,1,100,array[1,2]) is not null then raise exception 'unchecked'; end if;
  for i in 1..2 loop
    if dev_budget_rehearsal(actor,'review',permit,1,p_held=>100,p_manual=>1,p_operator=>reviewer) is null
      then raise exception 'review'; end if;
  end loop;
  if dev_budget_rehearsal(actor,'open',permit,1,100,array[1,2]) is null then raise exception 'rotation'; end if;
  if dev_budget_rehearsal(actor,'reserve',permit,1,p_slot=>1) is not null then raise exception 'stale'; end if;
end $test$;
reset role;
do $history$
declare
  actor uuid := '73000000-0000-4000-8000-000000000001';
  permit uuid := '73000000-0000-4000-8000-000000000003';
begin
  if (select count(*) from budget_rehearsal.dev_review)<>1
    or (select count(*) from budget_rehearsal.dev_snapshot)<>2
    or (select count(*) from budget_rehearsal.dev_receipt)<>3
    or exists (select from budget_rehearsal.prod_snapshot) then raise exception 'lost history'; end if;
  update dev_admin_users set active=false where user_id=actor;
  if dev_budget_rehearsal(actor,'view') is not null
    or dev_budget_rehearsal(actor,'reserve',permit,2,p_slot=>1) is not null
    then raise exception 'inactive admin retained access'; end if;
  update budget_rehearsal.dev_permit set revoked_at=clock_timestamp() where id=permit;
  begin
    delete from budget_rehearsal.dev_permit where id=permit;
    raise exception 'permit history deleted';
  exception when check_violation then null; end;
  begin
    update budget_rehearsal.dev_permit set revoked_at=null where id=permit;
    raise exception 'revoked permit reopened';
  exception when check_violation then null; end;
  insert into budget_rehearsal.dev_permit(admin_id,approval_reference,valid_until)
    values (actor,'new synthetic approval',clock_timestamp()+interval '1 hour');
  if dev_budget_rehearsal(actor,'view') is not null then raise exception 'new permit bypassed inactive membership'; end if;
  update dev_admin_users set active=true where user_id=actor;
  if dev_budget_rehearsal(actor,'view')->>'run' is distinct from '0'
    or dev_budget_rehearsal(actor,'view',permit) is not null
    or dev_budget_rehearsal(actor,'open',permit,0,100,array[1,2]) is not null
    then raise exception 'old permit replay or leaked history'; end if;
end $history$;
rollback;
