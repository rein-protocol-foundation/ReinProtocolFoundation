-- Synthetic data only. The normal Supabase test invocation rolls back.
begin;
set local plpgsql.check_asserts = on;
set local search_path = public, extensions, pg_temp;
insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000001001','reviewer@example.test');
insert into public.dev_admin_users(user_id,email) values ('00000000-0000-4000-8000-000000001001','reviewer@example.test');
insert into public.dev_community_contacts(id,first_source,deleted_at) values
  ('00000000-0000-4000-8000-000000001002','manual',now()),
  ('00000000-0000-4000-8000-000000001003','manual',null),
  ('00000000-0000-4000-8000-000000001004','manual',null);
insert into public.dev_contact_identities(contact_id,identity_kind,normalized_value) values
  ('00000000-0000-4000-8000-000000001003','email','fresh@example.test'),
  ('00000000-0000-4000-8000-000000001004','email','other@example.test');
insert into public.dev_rein_platform_links(id,platform,platform_workspace_id,platform_user_id,contact_id,
    status,verified_by,verified_at,validity_expires_at) values
  ('00000000-0000-4000-8000-000000001005','slack','W-VERIFY','U-VERIFY','00000000-0000-4000-8000-000000001002',
   'verified','fixture',now(),now()+interval '1 day'),
  ('00000000-0000-4000-8000-000000001006','slack','W-VERIFY','U-RACE','00000000-0000-4000-8000-000000001004',
   'verified','fixture',now(),now()+interval '1 day');
select * from public.dev_rein_revoke_platform_link('00000000-0000-4000-8000-000000001005','reviewer','original revocation','admin');
select * from public.dev_rein_revoke_platform_link('00000000-0000-4000-8000-000000001006','reviewer','race revocation','admin');

create function pg_temp.event(token text, actor text default 'U-VERIFY') returns void language sql as $$
  insert into public.dev_rein_ingress_assertions(assertion_token_hash,caller_id,platform,platform_workspace_id,
      platform_user_id,platform_channel_id,event_id,source,payload_digest,expires_at,created_at,event_at)
  values(token,'relay-test','slack','W-VERIFY',actor,'C-VERIFY',token,'relay','fixture',clock_timestamp()+interval '5 minutes',clock_timestamp(),clock_timestamp());
$$;
create function pg_temp.open_session(token text, actor text default 'U-VERIFY') returns void language sql as $$
  select pg_temp.event(token||'-start',actor);
  insert into public.dev_rein_link_sessions(platform,platform_workspace_id,platform_user_id,platform_channel_id,
    session_token_hash,created_by_caller_id,expires_at,opening_assertion_hash,created_at)
  values('slack','W-VERIFY',actor,'C-VERIFY',token,'relay-test',clock_timestamp()+interval '30 minutes',token||'-start',clock_timestamp());
$$;
create function pg_temp.issue(token text, code text, address text default 'fresh@example.test') returns void language plpgsql as $$
begin
  if not (select ok from public.dev_rein_issue_link_email_binding_code(token,address,encode(digest(address,'sha256'),'hex'),
    'f***',token||'-receipt-'||code,code,clock_timestamp()+interval '10 minutes',null,5,20))
    then raise exception 'fixture code issue failed'; end if;
  -- The fixture simulates multiple requests in one transaction. now() is fixed.
  update public.dev_rein_link_email_challenges set created_at=clock_timestamp() where code_hash=code;
end;
$$;
create function pg_temp.redeem(token text,code text,proof text) returns text language sql as $$
  select reason from public.dev_rein_complete_verified_link(token,code,interval '10 years','slack','W-VERIFY','U-VERIFY','agent',proof,
    encode(sha256(convert_to('fresh@example.test','UTF8')),'hex'));
$$;
select pg_temp.open_session('old');
select pg_temp.issue('old','old-code');
select pg_temp.event('old-proof');

do $test$
declare
  reviewer uuid := '00000000-0000-4000-8000-000000001001';
  deleted uuid := '00000000-0000-4000-8000-000000001002';
  target uuid := '00000000-0000-4000-8000-000000001003';
  link uuid := '00000000-0000-4000-8000-000000001005';
  race uuid := '00000000-0000-4000-8000-000000001006';
  review text := 'account checked independently';
  approved text := encode(sha256(convert_to('fresh@example.test','UTF8')),'hex');
begin
  assert not has_function_privilege('authenticated','public.dev_admin_open_slack_recovery(uuid,text,uuid,uuid,text,text)','execute');
  assert not has_function_privilege('anon','public.dev_rein_complete_verified_link(text,text,interval,text,text,text,text,text,text)','execute');
  assert not has_function_privilege('authenticated','public.prod_admin_open_slack_recovery(uuid,text,uuid,uuid,text,text)','execute');
  assert has_function_privilege('service_role','public.prod_admin_open_slack_recovery(uuid,text,uuid,uuid,text,text)','execute');
  assert not has_table_privilege('service_role','public.dev_rein_slack_recoveries','update');
  assert pg_temp.redeem('old','old-code','old-proof') = 'identity_revoked';
  assert not public.dev_admin_open_slack_recovery(link,'U-VERIFY',target,gen_random_uuid(),review,approved);
  assert not public.dev_admin_open_slack_recovery(link,'U-VERIFY',target,reviewer,'   ',approved);
  assert not public.dev_admin_open_slack_recovery(link,'U-OTHER',target,reviewer,review,approved);
  assert not public.dev_admin_open_slack_recovery(link,'U-VERIFY',deleted,reviewer,review,approved);
  assert not public.dev_admin_open_slack_recovery(race,'U-RACE',target,reviewer,review,approved), 'no registered account transfer';
  insert into public.dev_contributors(contact_id,status) values (target,'active');
  assert not public.dev_admin_open_slack_recovery(link,'U-VERIFY',target,reviewer,review,approved);
  update public.dev_contributors set status='inactive' where contact_id=target;
  assert not public.dev_admin_open_slack_recovery(link,'U-VERIFY',target,reviewer,review,null);
  assert public.dev_admin_open_slack_recovery(link,'U-VERIFY',target,reviewer,review,approved);
  assert not public.dev_admin_open_slack_recovery(link,'U-VERIFY',target,reviewer,review,approved);
  assert (select status = 'revoked' from public.dev_rein_platform_links where id = link);
  assert (select state = 'cancelled' and binding_code_hash is null from public.dev_rein_link_sessions where session_token_hash='old');
  assert not (select ok from public.dev_rein_validate_ingress_assertion('old-proof'));
end;
$test$;

select pg_temp.open_session('wrong');
select pg_temp.issue('wrong','wrong-code','other@example.test');
select pg_temp.event('wrong-proof');
select pg_temp.open_session('fresh');
select pg_temp.issue('fresh','superseded');
select pg_temp.event('before-resend');
select pg_temp.issue('fresh','new-code');
select pg_temp.event('another-user','U-OTHER');
select pg_temp.event('fresh-proof');
select pg_temp.event('late-delivery');
update public.dev_rein_ingress_assertions set event_at=now()-interval '2 minutes' where event_id='late-delivery';
do $test$
begin
  assert pg_temp.redeem('old','old-code','fresh-proof') = 'identity_revoked';
  assert pg_temp.redeem('wrong','wrong-code','wrong-proof') = 'contact_conflict';
  begin
    update public.dev_rein_link_sessions set opening_assertion_hash='old-proof' where session_token_hash='fresh';
    assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'identity_revoked';
    raise exception sqlstate 'Z0001';
  exception when sqlstate 'Z0001' then null; end;
  assert (select reason='identity_revoked' and contact_id is null and link_id is null from public.dev_rein_complete_verified_link(
    'fresh','new-code','10 years','slack','W-VERIFY','U-VERIFY','agent','fresh-proof',null));
  assert (select state='awaiting_email' from public.dev_rein_link_sessions where session_token_hash='fresh');
  assert pg_temp.redeem('fresh','new-code','late-delivery') = 'identity_revoked';
  assert pg_temp.redeem('fresh','new-code','old-proof') = 'identity_revoked';
  assert pg_temp.redeem('fresh','new-code','another-user') = 'identity_revoked';
  assert pg_temp.redeem('fresh','new-code','before-resend') = 'identity_revoked';
  assert pg_temp.redeem('fresh','superseded','fresh-proof') = 'binding_code_invalid';
  assert (select count(*)=0 from public.dev_rein_platform_links where platform_workspace_id='W-VERIFY' and status='verified');
  -- A revoked reviewer, a new conflicting binding or a target deletion invalidates recovery.
  update public.dev_admin_users set active=false where email='reviewer@example.test';
  assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'identity_revoked';
  update public.dev_admin_users set active=true where email='reviewer@example.test';
  begin
    insert into public.dev_rein_platform_links(platform,platform_workspace_id,platform_user_id,contact_id,
       status,verified_by,verified_at,validity_expires_at)
    values ('slack','W-OTHER','U-OTHER','00000000-0000-4000-8000-000000001003','verified','fixture',now(),now()+interval '1 day');
    assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'contact_conflict';
    raise exception sqlstate 'Z0001';
  exception when sqlstate 'Z0001' then null; end;
  begin
    update public.dev_community_contacts set deleted_at=now() where id='00000000-0000-4000-8000-000000001003';
    assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'contact_not_registered';
    raise exception sqlstate 'Z0001';
  exception when sqlstate 'Z0001' then null; end;
  begin
    update public.dev_rein_slack_recoveries set expires_at=clock_timestamp();
    assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'identity_revoked';
    raise exception sqlstate 'Z0001';
  exception when sqlstate 'Z0001' then null; end;
  begin
    update public.dev_contributors set status='active' where contact_id='00000000-0000-4000-8000-000000001003';
    assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'contact_conflict';
    raise exception sqlstate 'Z0001';
  exception when sqlstate 'Z0001' then null; end;
  assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'linked';
  assert not (select ok from public.dev_rein_validate_ingress_assertion('fresh-proof'));
  assert (select state='cancelled' from public.dev_rein_link_sessions where session_token_hash='wrong');
  assert pg_temp.redeem('fresh','new-code','fresh-proof') = 'binding_already_completed';
  assert (select status='resolved' and not is_active_contributor and not is_director
          from public.dev_rein_resolve_platform_contact('slack','W-VERIFY','U-VERIFY'));
  assert (select deleted_at is not null from public.dev_community_contacts where id='00000000-0000-4000-8000-000000001002');
  assert (select count(*)=1 from public.dev_rein_slack_recoveries r join public.dev_rein_platform_links l
     on l.id=r.new_link_id where l.status='verified' and l.contact_id=r.target_contact_id
     and r.previous_link_id<>l.id and r.revoked_snapshot->>'revoked_reason'='original revocation');
  assert (select count(*)=3 from public.dev_admin_audit_log where entity_id='00000000-0000-4000-8000-000000001005'
    or action='identity_link.reverified' and details->>'previous_link_id'='00000000-0000-4000-8000-000000001005');
  assert public.dev_admin_open_slack_recovery('00000000-0000-4000-8000-000000001006','U-RACE',
    '00000000-0000-4000-8000-000000001004','00000000-0000-4000-8000-000000001001','verified same owner',encode(sha256(convert_to('other@example.test','UTF8')),'hex'));
end;
$test$;
select pg_temp.open_session('recovery-race','U-RACE');
select pg_temp.issue('recovery-race','race-code','other@example.test');
select pg_temp.event('race-proof','U-RACE');

-- Only the local Docker race harness needs a committed fixture.
\if :{?recovery_race}
commit;
\else
rollback;
\endif
