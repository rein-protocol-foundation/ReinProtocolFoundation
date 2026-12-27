-- Only synthetic fixtures. The clock, identities, proposals and decisions all roll back.
begin;
do $permissions$
declare
  prefix text;
  tbl text;
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    foreach tbl in array array['review_policy','review_assignment','review_confirmation','review_receipt','review_decision'] loop
      if not (select relrowsecurity from pg_class where oid=('events_vote.'||prefix||tbl)::regclass)
        or has_table_privilege('service_role','events_vote.'||prefix||tbl,'select,insert,update,delete') then
        raise exception 'exposed review table';
      end if;
    end loop;
    if has_function_privilege('authenticated',prefix||'events_review(text,text,text,text,jsonb)','execute')
      or has_function_privilege('anon',prefix||'events_review(text,text,text,text,jsonb)','execute')
      or has_function_privilege('service_role','events_vote.'||prefix||'record_review(text)','execute')
      or not has_function_privilege('service_role',prefix||'events_review(text,text,text,text,jsonb)','execute')
      then raise exception 'unexpected permissions'; end if;
  end loop;
end $permissions$;

create or replace function events_vote.dev_instant() returns timestamptz language sql volatile
  set search_path = '' as $$ select current_setting('fixture.instant')::timestamptz $$;
set local fixture.instant='2054-03-15 12:00:00Z';
insert into dev_community_contacts(id,first_source)
  select ('10000000-0000-4000-8000-00000000000'||n)::uuid,'manual' from generate_series(1,3) n;
insert into dev_contributors(contact_id,status) select id,'active' from dev_community_contacts
  where id::text like '10000000-0000-4000-8000-00000000000%';
insert into dev_people(slug,display_name,person_type,role,contact_id,authorization_status)
  values ('test-review','Fixture','director','Director','10000000-0000-4000-8000-000000000002','active');
insert into dev_rein_platform_links(platform,platform_workspace_id,platform_user_id,contact_id,
  status,validity_expires_at,verified_at,verified_by)
  select 'slack','T1','U'||n,('10000000-0000-4000-8000-00000000000'||n)::uuid,
    'verified','2055-01-01','2054-01-01','fixture' from generate_series(1,3) n;
insert into dev_rein_service_callers(caller_id,label,credential_hash,scopes,platform_allowlist,channel_allowlist,created_by)
  values ('review','fixture','digest',array['governance.propose','governance.read','ingress.relay'],
    '[{"platform":"slack","workspace_id":"T1"}]','["C1","D2","D3"]','fixture'),
    ('vote','fixture','other',array['events.vote'],'[{"platform":"slack","workspace_id":"T1"}]','["D2"]','fixture');
insert into events_vote.dev_round(id,authorization_reference,workspace_id,caller_id,vote_type,anchor_at,opens_at)
  values ('20000000-0000-4000-8000-000000000001','fixture','T1','vote','fixture_events',
    '2054-03-04 18:00Z','2054-03-18 17:00Z');
insert into events_vote.dev_review_policy(round_id,caller_id,channel_id,opens_at,closes_at,authorization_reference)
  select id,'review','C1','2054-03-16 12:00Z','2054-03-17 17:00Z','fixture' from events_vote.dev_round;
set local fixture.instant='2054-03-16 12:01Z';
create function pg_temp.proof(token text,uid text default 'U1',dm text default 'C1',raw_body text default null)
returns text language plpgsql as $$
begin
  insert into dev_rein_ingress_assertions(assertion_token_hash,caller_id,platform,platform_workspace_id,
    platform_user_id,platform_channel_id,event_id,source,payload_digest,expires_at,event_at)
  values (token,'review','slack','T1',uid,dm,token,case when raw_body is null then 'relay' else 'http_signature' end,
    coalesce(encode(sha256(convert_to(raw_body,'UTF8')),'hex'),'fixture'),
    events_vote.dev_instant()+interval '5 minutes',events_vote.dev_instant());
  return token;
end $$;
create function pg_temp.doc(n int,dest text,minor int default 0) returns jsonb language sql as $$
  select jsonb_build_object('id','30000000-0000-4000-8000-00000000000'||n,'voteType','fixture_events',
    'title','Synthetic event','requestedMinor',minor,'currency','USD','eventMaterials',f,'reviewRoute',dest,
    'summary',jsonb_build_object('reviewOnly',dest,'event',f,'summary','already approved')::text,
    'opensAt','2054-03-16T12:00:00Z','closesAt','2054-03-17T17:00:00Z')
  from (select '{"purpose":"test","audience":"test","registration":"test","agenda":"test",
    "deliverables":"test","riskPlan":"test","format":"online","startAt":"2054-03-21T16:00:00Z",
    "timeZone":"UTC","durationMinutes":60,"expectedAttendance":10,"capacity":20,"routineExchange":true,
    "participantFeeMinor":0,"reimbursementExpected":false,"contractualCommitments":false,
    "noHiddenCosts":true,"sensitiveRisk":false,"externalEndorsement":false,"otherExceptions":false,
    "budgetItems":"fixture","estimateBasis":"fixture"}'::jsonb ||
    jsonb_build_object('otherExceptions',n in (2,3)) f) e
$$;
create function pg_temp.run(token text,action text,doc jsonb) returns jsonb language sql as $$
  select dev_events_review('review','digest',token,action,doc)
$$;
do $disabled$
begin
  if pg_temp.run(pg_temp.proof('missing'),'prepare',pg_temp.doc(1,'fast_review'))->>'reason'
     is distinct from 'review_paused' then raise exception 'missing fast reviewer'; end if;
  if pg_temp.run('missing','prepare',pg_temp.doc(2,'owner_review'))->>'reason'
     is distinct from 'review_paused' then raise exception 'missing owner'; end if;
  begin
    insert into dev_rein_proposals(proposer_contact_id,title,vote_type)
      values ('10000000-0000-4000-8000-000000000001','Bypass','fixture_events');
    raise exception 'generic bypass';
  exception when check_violation then null; end;
end $disabled$;
insert into events_vote.dev_review_assignment(round_id,route,link_id,dm_id,valid_from,valid_until,authorization_reference)
  select p.round_id,dest,l.id,'D'||right(l.platform_user_id,1),p.opens_at,p.closes_at,'fixture'
  from events_vote.dev_review_policy p cross join (values ('fast_review','U2'),('owner_review','U2'),
    ('proxy_review','U3')) roles(dest,uid) join dev_rein_platform_links l on l.platform_user_id=uid;

do $prepare$
declare d jsonb;
begin
  if pg_temp.run('missing','prepare',pg_temp.doc(2,'proxy_review')) is not null or
     pg_temp.run('missing','prepare',pg_temp.doc(1,'fast_review',1)) is not null or
     pg_temp.run(pg_temp.proof('wrong','U1','D2'),'prepare',pg_temp.doc(1,'fast_review')) is not null
    then raise exception 'untrusted route or channel'; end if;
  d := pg_temp.run(pg_temp.proof('prep1'),'prepare',pg_temp.doc(1,'fast_review'));
  if d->>'status' is distinct from 'prepared' or d->>'approved' is distinct from 'false'
    or exists(select from dev_rein_proposals where id=(d->>'proposalId')::uuid) then raise exception 'invalid prepare'; end if;
  perform pg_temp.run(pg_temp.proof('prep2'),'prepare',pg_temp.doc(2,'owner_review'));
  perform pg_temp.run(pg_temp.proof('prep4'),'prepare',pg_temp.doc(4,'board_review',1));
end $prepare$;

set local fixture.instant='2054-03-16 12:02Z';
select pg_temp.proof('send1');
-- Race boundary. Two clients use the same prepared document and send1.
do $submit$
declare
  d jsonb;
  resp jsonb;
  retry jsonb;
  raw_body text;
begin
  select pg_temp.doc(1,'fast_review')||jsonb_build_object('confirmationId',id) into strict d
    from events_vote.dev_review_confirmation where event_id='prep1';
  if pg_temp.run('prep1','submit',d) is not null or pg_temp.run('send1','submit',d||'{"title":"Changed"}') is not null
    or pg_temp.run(pg_temp.proof('wrong-author','U3'),'submit',d) is not null then raise exception 'bad confirmation'; end if;
  resp := pg_temp.run('send1','submit',d);
  retry := pg_temp.run('send1','submit',d);
  if resp->>'status' is distinct from 'pending' or resp is distinct from retry or
    pg_temp.run('wrong-author','status',d) is not null or
    pg_temp.run('send1','status',d) is distinct from resp then raise exception 'invalid receipt'; end if;
  begin
    update dev_rein_proposals set title='edited' where id=(d->>'id')::uuid;
    raise exception 'silent edit';
  exception when check_violation then null; end;
  perform set_config('fixture.instant','2054-03-16 12:03Z',true);
  raw_body := jsonb_build_object('team_id','T1','event_id','Ev1','type','event_callback','event',
    jsonb_build_object('user','U2','channel','D2','type','message','channel_type','im',
      'text','review '||(resp->>'receiptId')||' v1 approved'))::text;
  perform pg_temp.proof('Ev1','U2','D2',raw_body);
  if events_vote.dev_record_review(replace(raw_body,'approved','rejected')) or
    not events_vote.dev_record_review(raw_body) or not events_vote.dev_record_review(raw_body) or
    pg_temp.run('send1','status',d)->>'approved' is distinct from 'true' then raise exception 'bad review evidence'; end if;

  select pg_temp.doc(2,'owner_review')||jsonb_build_object('confirmationId',id) into strict d
    from events_vote.dev_review_confirmation where event_id='prep2';
  update events_vote.dev_review_assignment set revoked_at=now() where route='owner_review';
  if pg_temp.run(pg_temp.proof('send2'),'submit',d) is not null then raise exception 'stale owner'; end if;
  if pg_temp.run('send2','prepare',pg_temp.doc(3,'proxy_review'))->>'status' is distinct from 'prepared'
    then raise exception 'missing proxy'; end if;
  select pg_temp.doc(4,'board_review',1)||jsonb_build_object('confirmationId',id) into strict d
    from events_vote.dev_review_confirmation where event_id='prep4';
  if pg_temp.run(pg_temp.proof('send4'),'submit',d)->>'status' is distinct from 'pending'
    then raise exception 'budget not routed'; end if;
  if not exists(select from dev_rein_proposals where id=(d->>'id')::uuid and requested_minor=1 and currency='USD')
    then raise exception 'lost budget'; end if;
end $submit$;

savepoint identity_change;
update dev_rein_platform_links set verified_at='2054-03-16 12:02Z' where platform_user_id='U2';
do $binding$
begin
  if pg_temp.run(pg_temp.proof('rebound'),'prepare',pg_temp.doc(5,'fast_review'))->>'reason'
    is distinct from 'review_paused' then raise exception 'appointment followed reverification'; end if;
end $binding$;
rollback to identity_change;

savepoint early_exit;
update dev_rein_proposals set status='withdrawn' where id='30000000-0000-4000-8000-000000000001';
do $withdrawn$
begin
  if pg_temp.run('send1','status',pg_temp.doc(1,'fast_review'))->>'status' is distinct from 'withdrawn'
    then raise exception 'withdrawal overlooked'; end if;
end $withdrawn$;
rollback to early_exit;

set local fixture.instant='2054-03-16 12:18Z';
do $expired$
declare d jsonb;
begin
  select pg_temp.doc(3,'proxy_review')||jsonb_build_object('confirmationId',id) into strict d
    from events_vote.dev_review_confirmation where event_id='send2';
  if pg_temp.run(pg_temp.proof('expired'),'submit',d) is not null then raise exception 'expired confirmation'; end if;
end $expired$;

set local fixture.instant='2054-03-17 17:00Z';
do $freeze$
begin
  if pg_temp.run(pg_temp.proof('late'),'prepare',pg_temp.doc(5,'fast_review'))->>'reason'
    is distinct from 'board_recheck_required' then raise exception 'late admission'; end if;
  begin
    insert into events_vote.dev_snapshot(round_id,candidates)
      select id,array['30000000-0000-4000-8000-000000000001'::uuid] from events_vote.dev_round;
    raise exception 'nonboard candidate';
  exception when raise_exception then if sqlerrm <> 'unconfirmed board candidates' then raise; end if; end;
  insert into events_vote.dev_snapshot(round_id,candidates)
    select id,array['30000000-0000-4000-8000-000000000004'::uuid] from events_vote.dev_round;
end $freeze$;
set local fixture.instant='2054-03-18 18:00Z';
savepoint election;
insert into events_vote.dev_ballot(round_id,voter,choice,event_id,cast_at)
  select id,'10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000004',
    'EvVote','2054-03-18 17:10Z' from events_vote.dev_round;
insert into events_vote.dev_release(round_id,decision,approval_reference)
  select id,events_vote.dev_tally(id)->'decision','fixture' from events_vote.dev_round;
do $selected$
declare answer jsonb;
begin
  answer := pg_temp.run(pg_temp.proof('winner'),'status',pg_temp.doc(4,'board_review',1));
  if answer->>'status' is distinct from 'selected' or answer->>'approved' is distinct from 'false'
    or answer->>'authorizesSpending' is distinct from 'false' then raise exception 'unwarranted approval'; end if;
end $selected$;
rollback to election;

do $release$
declare d jsonb := pg_temp.doc(4,'board_review',1);
begin
  if pg_temp.run(pg_temp.proof('result'),'status',d)->>'status' is distinct from 'pending'
    then raise exception 'unreleased result'; end if;
  insert into events_vote.dev_release(round_id,decision,approval_reference)
    select id,events_vote.dev_tally(id)->'decision','fixture' from events_vote.dev_round;
  if pg_temp.run('result','status',d)->>'status' is distinct from 'no_winner'
    then raise exception 'wrong result'; end if;
  update events_vote.dev_release set revoked_at=now();
  if pg_temp.run('result','status',d)->>'status' is distinct from 'pending'
    then raise exception 'revoked result'; end if;
  update dev_contributors set status='inactive' where contact_id='10000000-0000-4000-8000-000000000001';
  if pg_temp.run('result','status',d) is not null then raise exception 'revoked author'; end if;
end $release$;
rollback;
