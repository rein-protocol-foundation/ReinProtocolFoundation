-- Disposable DB only. No sender, provider, real identity or wall-clock override.
begin;
insert into public.dev_community_contacts(id,first_source) values
 ('10000000-0000-4000-8000-000000000001','manual'),('10000000-0000-4000-8000-000000000002','manual');
insert into public.dev_contributors(contact_id) select id from public.dev_community_contacts
 where id in ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002');
insert into public.dev_rein_platform_links(id,platform,platform_workspace_id,platform_user_id,contact_id,
 status,validity_expires_at,verified_at,verified_by)
 select id,'slack','team','U'||right(id::text,1),id,'verified',now()+interval '7 days',now(),'fixture'
 from public.dev_community_contacts where id in ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002');
insert into public.dev_rein_service_callers(caller_id,label,credential_hash,scopes,platform_allowlist,channel_allowlist,created_by)
 values ('worker','fixture','digest',array['activity.reminders'],'[{"platform":"slack","workspace_id":"team"}]','["DTEST"]','fixture'),
        ('relay','fixture','relayhash',array['ingress.relay'],'[{"platform":"slack","workspace_id":"team"}]','["DTEST"]','fixture');
insert into public.dev_events(id,slug,title,summary,format,timezone,external_registration_url,relationship)
 values ('20000000-0000-4000-8000-000000000001','reminder-fixture','Fixture','Test','online',
   'UTC',
   'https://example.invalid','Independent');
-- Keep the accepting instant in the local daytime throughout the year.
update public.dev_events set timezone = (select name from pg_timezone_names
 where name like 'Etc/GMT%' and extract(hour from now() at time zone name)=12 limit 1)
 where slug='reminder-fixture';
insert into public.dev_event_sessions(id,event_id,starts_at,ends_at) values
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
 date_trunc('second',now())+interval '24 hours -10 seconds',now()+interval '25 hours');

create function pg_temp.call_reminder(op text, args jsonb default '{}') returns jsonb language sql as $$
 select public.dev_activity_reminder('worker','digest',op,
 '{"workspaceId":"team","pilotId":"pilot","activityId":"20000000-0000-4000-8000-000000000001"}'::jsonb || args)
$$;
do $test$
begin
  if pg_temp.call_reminder('snapshot') is not null then raise exception 'Ordinary event enrolled'; end if;
end
$test$;
insert into public.dev_event_reminder_pilots(event_id,session_id,workspace_id,pilot_id,space_id,
 caller_id,private_space_reference,approval_reference,approved_publication,lead_contact_id,lead_link_id,accepted_link_id,consent_reference,state,valid_until)
 values ('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','team','pilot','DTEST',
 'worker','fixture-private','fixture-approval',now(),'10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',
 '10000000-0000-4000-8000-000000000001','fixture-acceptance','active',now()+interval '7 days');
-- End of enrollment fixture.
-- Same synthetic event. Keep the original intake-only checks independent.
savepoint delivery_test;
insert into public.dev_rein_service_callers(caller_id,label,credential_hash,scopes,platform_allowlist,channel_allowlist,created_by)
 values ('sender','fixture','sendhash',array['activity.delivery'],'[{"platform":"slack","workspace_id":"team"}]','["DTEST"]','fixture');
update public.dev_events set publication_status='published',published_at=now() where slug='reminder-fixture';
insert into public.dev_event_delivery_grants(event_id,lead_link_id,sender_id,bot_user_id,authorization_reference,valid_until)
 select event_id,lead_link_id,'sender','UBOT','synthetic-only',now()+interval '1 day'
 from public.dev_event_reminder_pilots where pilot_id='pilot';
create function pg_temp.send_test(op text, args jsonb) returns jsonb language sql as $$
 select public.dev_activity_delivery('sender','sendhash',op,args)
$$;
do $delivery$
declare
  snap jsonb := pg_temp.call_reminder('snapshot');
  body jsonb;
  accepted jsonb;
  permit jsonb;
  evidence jsonb;
  result jsonb;
  ms bigint := (extract(epoch from (snap->>'startsAt')::timestamptz)*1000)::bigint;
  k text;
  role_name text;
  prefix text;
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    foreach role_name in array array['anon','authenticated'] loop
      if has_function_privilege(role_name,prefix||'activity_delivery(text,text,text,jsonb)','EXECUTE')
        or has_table_privilege(role_name,prefix||'event_delivery_attempts','select,insert,update,delete')
        or has_table_privilege(role_name,prefix||'event_delivery_grants','select,insert,update,delete')
        then raise exception 'Client can deliver'; end if;
    end loop;
  end loop;
  k := encode(sha256(convert_to('["team","pilot","20000000-0000-4000-8000-000000000001"]','UTF8')),'hex');
  k := encode(sha256(convert_to('["'||k||'",'||ms||',24]','UTF8')),'hex');
  body := jsonb_build_object('workspaceId','team','pilotId','pilot','activityId',snap->'activityId',
    'revision',snap->'revision','leadId','U1','spaceId','DTEST','hours',24,'deliveryKey',k,
    'dueAt',ms-86400000,'expiresAt',ms-86400000+90000);
  accepted := pg_temp.call_reminder('dispatch',body);
  body := body || jsonb_build_object('receiptId',accepted->'receiptId','botUserId','UBOT','peerId','U1',
    'verifiedAt',floor(extract(epoch from clock_timestamp())*1000));
  if accepted->>'status' is distinct from 'accepted' then raise exception 'Intake unavailable'; end if;
  update public.dev_event_delivery_grants set revoked_at=now() where sender_id='sender';
  if pg_temp.send_test('claim',body) is not null then raise exception 'Revoked grant'; end if;
  update public.dev_event_delivery_grants set revoked_at=null where sender_id='sender';
  begin
    update public.dev_contributors set status='inactive' where contact_id='10000000-0000-4000-8000-000000000001';
    if pg_temp.send_test('claim',body) is not null then raise exception 'Role loss'; end if;
    -- Rewind the synthetic invalidation before exercising a different outcome.
    raise sqlstate 'Z0001';
  exception when sqlstate 'Z0001' then null;
  end;
  set local role service_role;
  if public.dev_activity_delivery('worker','digest','claim',body) is not null
    or pg_temp.send_test('claim',body||'{"spaceId":"DOTHER"}') is not null
    or pg_temp.send_test('claim',body||'{"peerId":"U2"}') is not null
    or pg_temp.send_test('claim',body||'{"botUserId":"UOTHER"}') is not null
    or pg_temp.send_test('claim',body||'{"verifiedAt":1}') is not null
    or pg_temp.send_test('claim',body||'{"revision":0}') is not null
    or pg_temp.send_test('claim',body||'{"expiresAt":1}') is not null
    then raise exception 'Unauthorised delivery'; end if;
  permit := pg_temp.send_test('claim',body);
  if permit->>'attemptId' is null or pg_temp.send_test('claim',body) is not null
    or (permit->>'notAfter')::bigint > extract(epoch from clock_timestamp())*1000+3000
    then raise exception 'Missing, excessive or duplicate permit'; end if;
  evidence := body || jsonb_build_object('attemptId',permit->'attemptId','clientMsgId',permit->'attemptId',
    'messageTs',extract(epoch from clock_timestamp())::text);
  reset role;
  update public.dev_event_reminder_pilots set state='cancelled' where pilot_id='pilot';
  set local role service_role;
  if pg_temp.call_reminder('receipt',body) is distinct from accepted
    or pg_temp.send_test('claim',body) is not null
    or pg_temp.send_test('confirm',evidence||'{"messageTs":"1000000000.000000"}') is not null
    or pg_temp.send_test('confirm',evidence||'{"botUserId":"UOTHER"}') is not null
    or pg_temp.send_test('confirm',evidence||'{"clientMsgId":"another"}') is not null
    or pg_temp.send_test('confirm',evidence||'{"leadId":"U2"}') is not null
    then raise exception 'Uncertain attempt overwritten or mismatched evidence accepted'; end if;
  result := pg_temp.send_test('confirm',evidence);
  if result is distinct from (accepted || '{"status":"delivered"}')
    or pg_temp.send_test('confirm',evidence) is distinct from result
    or pg_temp.call_reminder('receipt',body) is distinct from result
    or pg_temp.send_test('claim',body) is not null
    then raise exception 'Delivery confirmation not idempotent'; end if;
  reset role;
end
$delivery$;
rollback to delivery_test;

do $test$
declare
  snap jsonb;
  original_delay jsonb;
  body jsonb;
  saved jsonb;
  ms bigint;
  k text;
  client text;
  prefix text;
  proof uuid := gen_random_uuid();
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    foreach client in array array['anon','authenticated'] loop
      if has_function_privilege(client,prefix||'activity_reminder(text,text,text,jsonb)','EXECUTE')
        or has_table_privilege(client,prefix||'event_reminder_pilots','select,insert,update,delete')
        or has_table_privilege(client,prefix||'event_reminder_receipts','select,insert,update,delete') then
        raise exception 'Unexpected client privilege';
      end if;
    end loop;
  end loop;
  if public.dev_reminder_allowed_at('2030-01-10 21:00Z','UTC') <> '2030-01-11 09:00Z'
    or public.dev_reminder_allowed_at('2030-01-10 20:59Z','UTC') <> '2030-01-10 20:59Z'
    or public.dev_reminder_allowed_at('2030-01-10 09:00Z','UTC') <> '2030-01-10 09:00Z'
    or public.dev_reminder_allowed_at('2027-03-14 06:00Z','America/Los_Angeles') <> '2027-03-14 16:00Z'
    then raise exception 'Quiet hours or DST'; end if;
  if pg_temp.call_reminder('snapshot')->>'status' <> 'paused' then raise exception 'Draft activated'; end if;
  update public.dev_events set publication_status='published',published_at=now()-interval '1 second' where slug='reminder-fixture';
  if pg_temp.call_reminder('snapshot')->>'status' is distinct from 'paused' then raise exception 'Wrong publication'; end if;
  update public.dev_events set published_at=now() where slug='reminder-fixture';
  set local role service_role;
  snap := pg_temp.call_reminder('snapshot');
  if snap->>'leadId' is distinct from 'U1' or snap->>'status' <> 'active' or snap <> pg_temp.call_reminder('snapshot')
    or snap->>'spaceId' <> 'DTEST' or snap->>'snooze' is not null then raise exception 'Bad snapshot %',snap; end if;
  if pg_temp.call_reminder('snapshot','{"pilotId":"other"}') is not null
    or pg_temp.call_reminder('snapshot','{"workspaceId":"other"}') is not null
    or pg_temp.call_reminder('receipt','{"deliveryKey":"absent"}') is not null
    then raise exception 'Scope or receipt leak'; end if;
  ms := (extract(epoch from (snap->>'startsAt')::timestamptz)*1000)::bigint;
  k := encode(sha256(convert_to('["team","pilot","20000000-0000-4000-8000-000000000001"]','UTF8')),'hex');
  k := encode(sha256(convert_to('["'||k||'",'||ms||',24]','UTF8')),'hex');
  body := jsonb_build_object('revision',snap->'revision','leadId','U1','spaceId','DTEST','hours',24,
    'deliveryKey',k,'dueAt',ms-86400000,'expiresAt',ms-86400000+90000);
  if pg_temp.call_reminder('dispatch',body||'{"leadId":"U2"}') is not null
    or pg_temp.call_reminder('dispatch',body||'{"spaceId":"other"}') is not null
    or pg_temp.call_reminder('dispatch',body||'{"dueAt":1}') is not null
    or pg_temp.call_reminder('dispatch',body||'{"revision":0}') is not null
    or pg_temp.call_reminder('dispatch',body||'{"deliveryKey":"fake"}') is not null
    then raise exception 'Accepted stale or forged dispatch'; end if;
  saved := pg_temp.call_reminder('dispatch',body);
  if saved->>'status' is distinct from 'accepted' or saved <> pg_temp.call_reminder('dispatch',body)
    or saved <> pg_temp.call_reminder('receipt',body) then raise exception 'Receipt mismatch %',saved; end if;
  reset role;
  update public.dev_rein_service_callers set scopes=array['governance.read','activity.reminders'] where caller_id='worker';
  if pg_temp.call_reminder('snapshot') is not null then raise exception 'Shared caller'; end if;
  update public.dev_rein_service_callers set scopes=array['activity.reminders'] where caller_id='worker';
  update public.dev_contributors set status='inactive' where contact_id='10000000-0000-4000-8000-000000000001';
  if pg_temp.call_reminder('snapshot') ? 'leadId' or pg_temp.call_reminder('dispatch',body) is not null
    or pg_temp.call_reminder('receipt',body)->>'status' <> 'rejected' then raise exception 'Role loss'; end if;
  update public.dev_contributors set status='active' where contact_id='10000000-0000-4000-8000-000000000001';
  snap := pg_temp.call_reminder('snapshot');
  if pg_temp.call_reminder('dispatch',body) is not null then raise exception 'Stale revision'; end if;

  insert into public.dev_rein_ingress_assertions(id,assertion_token_hash,caller_id,platform,platform_workspace_id,
    platform_user_id,platform_channel_id,event_id,source,payload_digest,expires_at,event_at)
    values(proof,'test-hash','relay','slack','team','U1','DTEST','test','relay','test',now()+interval '1 minute',now());
  body := body || jsonb_build_object('revision',snap->'revision','hours',2,'minutes',60,'requestId',proof);
  set local role service_role;
  if pg_temp.call_reminder('snooze',body) is not null then raise exception 'Worker approved delay'; end if;
  reset role;
  if pg_temp.call_reminder('snooze',body||'{"minutes":30}') is not null
    or pg_temp.call_reminder('snooze',body||'{"hours":24}') is not null
    or pg_temp.call_reminder('snooze',body) is null then raise exception 'Delay eligibility'; end if;
  snap := pg_temp.call_reminder('snapshot');
  original_delay := snap->'snooze';
  if original_delay is distinct from jsonb_build_object('id',proof,'hours',2,'minutes',60,
      'leadId','U1','authorized',true,'startsAt',snap->'startsAt','timeZone',snap->'timeZone')
    or pg_temp.call_reminder('snooze',body||jsonb_build_object('revision',snap->'revision')) is not null
    then raise exception 'Delay missing or repeated'; end if;
  update public.dev_event_reminder_pilots set lead_link_id='10000000-0000-4000-8000-000000000002',
    lead_contact_id='10000000-0000-4000-8000-000000000002',accepted_link_id=null,consent_reference=null,state='handoff_pending' where pilot_id='pilot';
  snap := pg_temp.call_reminder('snapshot');
  if snap ? 'leadId' or snap->>'status' <> 'handoff_pending' then raise exception 'Handoff leak'; end if;
  update public.dev_event_reminder_pilots set accepted_link_id=lead_link_id,consent_reference='fresh',state='active' where pilot_id='pilot';
  snap := pg_temp.call_reminder('snapshot');
  if snap->>'leadId' is distinct from 'U2' or snap->'snooze' is distinct from original_delay
    or original_delay->>'startsAt' <> snap->>'startsAt' or original_delay->>'timeZone' <> snap->>'timeZone'
    then raise exception 'Handoff lost the original authorization'; end if;
  body := body || '{"leadId":"U2"}';
  update public.dev_events set timezone='UTC' where slug='reminder-fixture';
  snap := pg_temp.call_reminder('snapshot');
  if snap->'snooze' is distinct from original_delay or snap->>'timeZone'=original_delay->>'timeZone'
    then raise exception 'Delay moved to another zone'; end if;
  update public.dev_event_sessions set starts_at=starts_at+interval '5 minutes' where id='30000000-0000-4000-8000-000000000001';
  snap := pg_temp.call_reminder('snapshot');
  if snap->'snooze' is distinct from original_delay or snap->>'startsAt'=original_delay->>'startsAt'
    or pg_temp.call_reminder('snooze',body||jsonb_build_object('revision',snap->'revision')) is not null
    then raise exception 'Delay moved to new schedule or reset'; end if;
  update public.dev_events set publication_status='cancelled' where slug='reminder-fixture';
  snap := pg_temp.call_reminder('snapshot');
  if snap ? 'leadId' or snap->>'status' <> 'cancelled' or pg_temp.call_reminder('dispatch',body) is not null
    then raise exception 'Cancellation'; end if;
  update public.dev_events set publication_status='published' where slug='reminder-fixture';
  if pg_temp.call_reminder('snapshot')->>'status' <> 'cancelled' then raise exception 'Reactivated'; end if;
end
$test$;
rollback;
