-- Disposable database only. The synthetic clock and every fixture roll back.
begin;
do $permissions$
declare
  prefix text;
  tbl text;
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    foreach tbl in array array['round','snapshot','ballot','release'] loop
      if not (select relrowsecurity from pg_class where oid = ('events_vote.'||prefix||tbl)::regclass)
        or has_table_privilege('service_role','events_vote.'||prefix||tbl,'SELECT, INSERT, UPDATE, DELETE')
        or has_table_privilege('authenticated','events_vote.'||prefix||tbl,'SELECT')
        or has_table_privilege('anon','events_vote.'||prefix||tbl,'SELECT') then
        raise exception 'unexpected access to %',tbl;
      end if;
    end loop;
    if has_function_privilege('anon',prefix||'events_vote(text,text,jsonb)','execute')
      or has_function_privilege('authenticated',prefix||'events_vote(text,text,jsonb)','execute')
      or not has_function_privilege('service_role',prefix||'events_vote(text,text,jsonb)','execute')
      or has_function_privilege('service_role','events_vote.'||prefix||'tally(uuid)','execute') then
      raise exception 'unexpected function permissions';
    end if;
  end loop;
end $permissions$;

create or replace function events_vote.dev_instant() returns timestamptz language sql volatile
  set search_path = '' as $$ select current_setting('fixture.instant')::timestamptz $$;
set local fixture.instant = '2026-03-16 12:00:00Z';

insert into dev_community_contacts(id,first_source)
  select ('10000000-0000-4000-8000-00000000000'||n)::uuid,'manual' from generate_series(1,3) n;
insert into dev_contributors(contact_id,status) values ('10000000-0000-4000-8000-000000000001','active');
insert into dev_people(slug,display_name,person_type,role,contact_id,authorization_status)
  select 'test-director-'||n,'Director '||n,'director','Director',
    ('10000000-0000-4000-8000-00000000000'||n)::uuid,
    case when n=3 then 'inactive' else 'active' end from generate_series(1,3) n;
insert into dev_rein_platform_links(platform,platform_workspace_id,platform_user_id,contact_id,
  status,validity_expires_at,verified_at,verified_by)
  select 'slack','T1','U'||n,('10000000-0000-4000-8000-00000000000'||n)::uuid,
    'verified','2030-01-01','2026-01-01','fixture' from generate_series(1,3) n;
insert into dev_rein_service_callers(caller_id,label,credential_hash,scopes,platform_allowlist,channel_allowlist,created_by)
  values ('fixture','fixture','digest',array['events.vote'],'[{"platform":"slack","workspace_id":"T1"}]',
    '["D1","D2","D3"]','fixture');

do $schedule$
begin
  begin
    insert into events_vote.dev_round(id,authorization_reference,workspace_id,caller_id,vote_type,anchor_at,opens_at)
    values (gen_random_uuid(),'fixture','T1','fixture','invalid_week','2026-03-11 17:00Z','2026-03-18 17:00Z');
    raise exception 'wrong week admitted';
  exception when check_violation then null; end;
end $schedule$;

-- Both 10:00 local, 335 elapsed hours apart.
insert into events_vote.dev_round(id,authorization_reference,workspace_id,caller_id,vote_type,anchor_at,opens_at)
  values ('20000000-0000-4000-8000-000000000001','fixture','T1','fixture','fixture_events',
    '2026-03-04 18:00Z','2026-03-18 17:00Z');
insert into dev_rein_proposals(id,proposer_contact_id,title,vote_type)
  select ('30000000-0000-4000-8000-00000000000'||n)::uuid,
    '10000000-0000-4000-8000-000000000001','Proposal '||n,'fixture_events' from generate_series(1,3) n;
savepoint larger_board;
insert into dev_community_contacts(id,first_source)
  select ('40000000-0000-4000-8000-00000000000'||n)::uuid,'manual' from generate_series(1,9) n;
insert into dev_people(slug,display_name,person_type,role,contact_id,authorization_status)
  select 'more-directors-'||n,'Director '||n,'director','Director',
    ('40000000-0000-4000-8000-00000000000'||n)::uuid,'active' from generate_series(1,9) n;
insert into dev_rein_proposals(proposer_contact_id,title,vote_type)
  select '10000000-0000-4000-8000-000000000001','Additional '||n,'fixture_events' from generate_series(1,8) n;
set local fixture.instant = '2026-03-17 17:00:00Z';
do $cap$
declare
  ids uuid[] := (select array_agg(id order by id) from dev_rein_proposals where vote_type='fixture_events');
begin
  begin
    insert into events_vote.dev_snapshot(round_id,candidates) select id,ids from events_vote.dev_round;
    raise exception '11 candidates admitted';
  exception when raise_exception then
    if sqlerrm <> 'invalid electorate or candidate count' then raise; end if;
  end;
  insert into events_vote.dev_snapshot(round_id,candidates) select id,ids[1:10] from events_vote.dev_round;
end $cap$;
rollback to larger_board;

set local fixture.instant = '2026-03-17 17:00:00Z';

-- Ordinary types retain their own rules and can still accept edits and polls.
insert into dev_rein_vote_types(vote_type,max_candidates,max_approvals_per_voter)
  values ('ordinary_fixture',4,2);
insert into dev_rein_proposals(proposer_contact_id,title,vote_type)
  values ('10000000-0000-4000-8000-000000000001','Ordinary','ordinary_fixture');
update dev_rein_proposals set title='Edited' where vote_type='ordinary_fixture';
insert into dev_rein_polls(creator_contact_id,title,vote_type,candidate_proposal_ids,opens_at,closes_at)
  select '10000000-0000-4000-8000-000000000001','Ordinary','ordinary_fixture',array[id],now(),now()+interval '1 hour'
    from dev_rein_proposals where vote_type='ordinary_fixture';

savepoint single_candidate;
insert into events_vote.dev_snapshot(round_id,candidates)
  select id,array['30000000-0000-4000-8000-000000000001'::uuid] from events_vote.dev_round;
rollback to single_candidate;

do $boundaries$
declare
  ids uuid[] := (select array_agg(id order by id) from dev_rein_proposals where vote_type='fixture_events');
begin
  begin
    insert into dev_rein_proposals(proposer_contact_id,title,vote_type,created_at)
      values ('10000000-0000-4000-8000-000000000001','late','fixture_events','2025-01-01');
    raise exception 'backdated submission admitted at cutoff';
  exception when check_violation then null; end;
  begin
    update dev_rein_proposals set title='Late edit' where id=ids[1];
    raise exception 'late edit admitted';
  exception when check_violation then null; end;
  begin
    insert into dev_rein_polls(creator_contact_id,title,vote_type,candidate_proposal_ids,opens_at,closes_at)
      values ('10000000-0000-4000-8000-000000000001','ordinary','fixture_events',ids,now(),now()+interval '1 hour');
    raise exception 'ordinary poll bypass';
  exception when check_violation then
    if sqlerrm <> 'reserved vote type' then raise; end if;
  end;
  begin
    insert into events_vote.dev_snapshot(round_id,candidates) select id,ids from events_vote.dev_round;
    raise exception 'cap exceeded';
  exception when raise_exception then
    if sqlerrm <> 'invalid electorate or candidate count' then raise; end if;
  end;
  begin
    insert into events_vote.dev_snapshot(round_id,candidates) select id,array[ids[1],ids[1]] from events_vote.dev_round;
    raise exception 'duplicate accepted';
  exception when raise_exception then
    if sqlerrm <> 'missing, duplicate or ineligible candidate' then raise; end if;
  end;
  insert into events_vote.dev_snapshot(round_id,candidates) select id,ids[1:2] from events_vote.dev_round;
end $boundaries$;

create function pg_temp.request(actor int, operation text, choice int default null)
returns jsonb language sql as $request$
  select jsonb_strip_nulls(jsonb_build_object(
    'roundId','20000000-0000-4000-8000-000000000001','workspaceId','T1',
    'channelId','D'||actor,'userId','U'||actor,'eventId','Ev'||actor,
    'timestamp',extract(epoch from current_setting('fixture.instant')::timestamptz)::text,
    'action',operation,'candidate','30000000-0000-4000-8000-00000000000'||choice))
$request$;
create function pg_temp.send(actor int, operation text, choice int default null)
returns jsonb language sql as $request$
  select public.dev_events_vote('fixture','digest',pg_temp.request(actor,operation,choice))
$request$;

-- Race fixture boundary
do $early$
begin
  if pg_temp.send(1,'abstain') is not null then raise exception 'early ballot'; end if;
end $early$;
set local fixture.instant = '2026-03-18 17:00:00Z';
update dev_people set authorization_status='active' where slug='test-director-3';
update dev_people set authorization_status='inactive' where slug='test-director-2';
do $eligibility$
begin
  if pg_temp.send(3,'approve',1) is not null or pg_temp.send(2,'approve',1) is not null
    or pg_temp.send(1,'approve',3) is not null or pg_temp.send(1,'approve') is not null
    or pg_temp.send(1,'abstain',1) is not null
    or dev_events_vote('fixture','digest',pg_temp.request(1,'approve',1)||'{"timestamp":"1773853199.999999"}') is not null
    or dev_events_vote('fixture','digest',pg_temp.request(1,'approve',1)||'{"workspaceId":"T2"}') is not null
    or dev_events_vote('fixture','wrong',pg_temp.request(1,'approve',1)) is not null
    or dev_events_vote('fixture','digest',pg_temp.request(1,'approve',1)||'{"role":"director"}') is not null
    or dev_events_vote('fixture','digest',pg_temp.request(1,'approve',1)||'{"channelId":"C1"}') is not null
    or prod_events_vote('fixture','digest',pg_temp.request(1,'approve',1)) is not null
    then raise exception 'unauthorized request'; end if;
end $eligibility$;
update dev_people set authorization_status='active' where slug='test-director-2';
update dev_people set authorization_status='inactive' where slug='test-director-3';

savepoint expired;
update dev_rein_platform_links set validity_expires_at='2026-03-18 17:00Z' where platform_user_id='U1';
do $expiry$
begin
  if pg_temp.send(1,'approve',1) is not null then raise exception 'expired identity'; end if;
end $expiry$;
rollback to expired;
savepoint empty_round;
set local role service_role;
do $vote$
begin
  if pg_temp.send(1,'candidates')->>'maxApprovalsPerVoter' is distinct from '1'
    or pg_temp.send(1,'approve',1) is distinct from '{"recorded":true}'::jsonb
    or pg_temp.send(1,'approve',1) is distinct from '{"recorded":true}'::jsonb
    or pg_temp.send(1,'approve',2) is not null
    or pg_temp.send(2,'approve',2) is null
    or pg_temp.send(1,'summary') is not null then raise exception 'vote or receipt mismatch'; end if;
end $vote$;
set local fixture.instant = '2026-03-18 17:45:00Z';
do $tie$
begin
  if pg_temp.send(1,'summary')#>>'{decision,outcome}' is distinct from 'no_winner'
    or pg_temp.send(3,'summary') is not null or pg_temp.send(3,'result') is not null
    then raise exception 'tie or privacy mismatch'; end if;
end $tie$;
rollback to empty_round;
do $abstain$
begin
  perform pg_temp.send(1,'abstain');
  perform pg_temp.send(2,'abstain');
  perform set_config('fixture.instant','2026-03-18 17:45:00Z',true);
  if pg_temp.send(1,'summary')->>'abstentions' is distinct from '2'
    or pg_temp.send(1,'summary')#>>'{decision,outcome}' is distinct from 'no_winner'
    then raise exception 'abstentions mismatch'; end if;
end $abstain$;
rollback to empty_round;
do $winner$
declare
  decision jsonb;
begin
  perform pg_temp.send(1,'approve',1);
  perform set_config('fixture.instant','2026-03-18 17:45:00Z',true);
  if pg_temp.send(2,'abstain') is not null then raise exception 'late ballot'; end if;
  decision := pg_temp.send(1,'summary')->'decision';
  if decision->>'winner' is distinct from '30000000-0000-4000-8000-000000000001'
    then raise exception 'winner mismatch'; end if;
  begin
    insert into events_vote.dev_release(round_id,decision,approval_reference)
      select id,'{}','fixture' from events_vote.dev_round;
    raise exception 'approval did not match';
  exception when raise_exception then
    if sqlerrm <> 'no matching closed result' then raise; end if;
  end;
  insert into events_vote.dev_release(round_id,decision,approval_reference)
    select id,decision,'fixture' from events_vote.dev_round;
  if pg_temp.send(3,'result') is distinct from jsonb_build_object('decision',decision)
    then raise exception 'release projection'; end if;
  update events_vote.dev_release set revoked_at=now();
  if pg_temp.send(3,'result') is not null then raise exception 'revoked approval'; end if;
end $winner$;
rollback;
