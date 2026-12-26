-- Disposable database only. Neither environment receives persistent test rows.
begin;
do $test$
declare
  prefix text;
  client text;
  rel text;
  event uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  lead_user uuid := gen_random_uuid();
  reviewer uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  assignment uuid := gen_random_uuid();
  first_id uuid := gen_random_uuid();
  second_id uuid := gen_random_uuid();
  evidence jsonb := '{"facts":"fixture","permission":"private only","evidence":"anonymous fixture"}';
  accepted timestamptz;
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    foreach client in array array['anon','authenticated','service_role'] loop
      foreach rel in array array['event_material_grants','event_materials','event_material_audit'] loop
        if has_table_privilege(client, prefix || rel, 'SELECT,INSERT,UPDATE,DELETE')
          or has_any_column_privilege(client, prefix || rel, 'SELECT,INSERT,UPDATE')
          or not (select relrowsecurity from pg_class where oid=(prefix || rel)::regclass)
          then raise exception 'Unexpected access to %', rel; end if;
      end loop;
      if has_function_privilege(client, prefix || 'event_material_action(uuid,uuid,text,uuid,uuid,text,jsonb,boolean)', 'EXECUTE')
        <> (client='service_role') then raise exception 'Unexpected action grant'; end if;
    end loop;
  end loop;

  insert into auth.users(id) values (lead_user),(reviewer),(outsider);
  insert into public.dev_events(id,slug,title,summary,format,timezone,external_registration_url,relationship)
    values(event,'private-review','Pilot','Test','online','UTC','https://example.invalid','Independent'),
          (other,'other-review','Other','Test','online','UTC','https://example.invalid','Independent');
  insert into public.dev_event_material_grants(id,event_id,lead_id,reviewer_id,authority_reference)
    values(assignment,event,lead_user,reviewer,'fixture-only');
  insert into public.dev_event_budgets(event_id,amount_minor,currency) values(event,100,'USD');
  set local role service_role;
  if public.dev_event_material_action(event,outsider,'list') is not null
    or public.prod_event_material_action(event,reviewer,'list') is not null
    or public.dev_event_material_action(event,reviewer,'submit',assignment,first_id,'anonymous_feedback',evidence,true) is not null
    or public.dev_event_material_action(event,lead_user,'submit',assignment,first_id,'anonymous_feedback',evidence,false) is not null
    or public.dev_event_material_action(event,lead_user,'submit',gen_random_uuid(),first_id,'anonymous_feedback',evidence,true) is not null
    then raise exception 'Missing authority or confirmation'; end if;
  perform public.dev_event_material_action(event,lead_user,'submit',assignment,first_id,'anonymous_feedback',evidence,true);
  perform public.dev_event_material_action(event,lead_user,'submit',assignment,first_id,'anonymous_feedback',evidence,true);
  perform public.dev_event_material_action(event,lead_user,'submit',assignment,second_id,'venue_record',evidence,true);
  if public.dev_event_material_action(event,lead_user,'submit',assignment,first_id,'venue_record',evidence,true) is not null
    or public.dev_event_material_action(event,reviewer,'list')::text like '%anonymous fixture%'
    or public.dev_event_material_action(event,reviewer,'accept',assignment,first_id,null,null,true) is not null
    or public.dev_event_material_action(other,reviewer,'preview',assignment,first_id) is not null
    or public.dev_event_material_action(event,lead_user,'preview',assignment,first_id) is not null
    or public.dev_event_material_action(event,outsider,'preview',assignment,first_id) is not null
    then raise exception 'Content or authority crossed a boundary'; end if;
  if public.dev_event_material_action(event,reviewer,'check',assignment,first_id) is distinct from '{"ok":true}'::jsonb
    or public.dev_event_material_action(event,reviewer,'accept',assignment,first_id,null,null,true) is not null
    or public.dev_event_material_action(event,reviewer,'preview',assignment,first_id) is distinct from evidence
    then raise exception 'Reviewer unable to preview'; end if;
  if public.dev_event_material_action(event,reviewer,'accept',assignment,first_id) is not null
    or public.dev_event_material_action(event,lead_user,'accept',assignment,first_id,null,null,true) is not null
    then raise exception 'Missing personal review'; end if;
  perform public.dev_event_material_action(event,reviewer,'accept',assignment,first_id,null,null,true);
  reset role;
  select accepted_at into strict accepted from public.dev_event_materials where id=first_id;
  if accepted is null then raise exception 'Acceptance missing'; end if;
  perform public.dev_event_material_action(event,reviewer,'accept',assignment,first_id,null,null,true);
  if (select accepted_at from public.dev_event_materials where id=first_id) <> accepted
    then raise exception 'Retry extended retention'; end if;

  alter table public.dev_event_material_audit add constraint reject_revoke check (action <> 'revoke') not valid;
  begin
    perform public.dev_event_material_action(event,lead_user,'revoke',assignment,first_id);
    raise exception 'Audit failure ignored';
  exception when check_violation then null;
  end;
  alter table public.dev_event_material_audit drop constraint reject_revoke;
  if (select revoked_at from public.dev_event_materials where id=first_id) is not null
    then raise exception 'Partial transaction'; end if;
  set local role service_role;
  perform public.dev_event_material_action(event,lead_user,'revoke',assignment,first_id);
  perform public.dev_event_material_action(event,lead_user,'revoke',assignment,first_id);
  if public.dev_event_material_action(event,reviewer,'check',assignment,first_id) is not null
    or public.dev_event_material_action(event,reviewer,'preview',assignment,first_id) is not null
    or public.dev_event_material_action(event,reviewer,'accept',assignment,first_id,null,null,true) is not null
    or public.dev_event_material_action(event,reviewer,'preview',assignment,second_id) is distinct from evidence
    then raise exception 'Revocation scope incorrect'; end if;
  reset role;
  update public.dev_event_materials set accepted_at=now()-interval '720 hours' where id=first_id;
  update public.dev_event_materials set accepted_at=now()-interval '719 hours' where id=second_id;
  perform public.dev_clear_expired_event_materials();
  perform public.dev_clear_expired_event_materials();
  if (select payload from public.dev_event_materials where id=first_id) is not null
    or (select payload from public.dev_event_materials where id=second_id) is distinct from evidence
    or (select count(*) from public.dev_event_material_audit where material_id=first_id) <> 5
    then raise exception 'Cleanup or audit mismatch'; end if;
  update public.dev_event_materials set accepted_at=now()-interval '720 hours' where id=second_id;
  if public.dev_event_material_action(event,reviewer,'preview',assignment,second_id) is not null
    then raise exception 'Expired content returned before daily cleanup'; end if;
  update public.dev_event_material_grants set disabled_at=now() where id=assignment;
  if public.dev_event_material_action(event,reviewer,'list') is not null
    or (select publication_status from public.dev_events where id=event) <> 'draft'
    or (select amount_minor from public.dev_event_budgets where event_id=event) <> 100
    then raise exception 'Grant, publication or budget changed unexpectedly'; end if;
end
$test$;
rollback;
