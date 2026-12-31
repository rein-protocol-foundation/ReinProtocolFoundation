-- Disposable database only. No provider, real account, job or live reminder row.
begin;
do $acl$
declare
  prefix text;
  role_name text;
  relation text;
begin
  foreach prefix in array array['dev_','prod_'] loop
    foreach role_name in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(role_name,prefix||'reminder_rehearsal(uuid,uuid,text,integer,timestamptz,integer)',
        'execute') <> (role_name='service_role') then raise exception 'unexpected RPC privilege'; end if;
      foreach relation in array array['permit','receipt','visibility','audit'] loop
        if has_table_privilege(role_name,'reminder_rehearsal.'||prefix||relation,'select,insert,update,delete')
          or has_any_column_privilege(role_name,'reminder_rehearsal.'||prefix||relation,'select,insert,update')
          or not (select relrowsecurity from pg_class where oid=('reminder_rehearsal.'||prefix||relation)::regclass)
          then raise exception 'private table exposed'; end if;
      end loop;
    end loop;
  end loop;
end $acl$;

create function pg_temp.ident(n integer) returns uuid language sql immutable as $$
  select ('72000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id) select pg_temp.ident(n) from generate_series(1,4) n;
insert into dev_admin_users(user_id,email)
  select pg_temp.ident(n),'rehearsal'||n||'@example.invalid' from generate_series(1,3) n;
insert into dev_events(id,slug,title,summary,format,timezone,external_registration_url,relationship,attendance_status)
  select pg_temp.ident(n),'simulation-'||n,'Fixture','Private','online','UTC','https://example.invalid',
    'Independent',case when n=15 then 'open' else 'closed' end from generate_series(11,16) n;
insert into dev_admin_audit_log(actor_type,actor_id,action,entity_type,entity_id)
  select 'admin',pg_temp.ident(1)::text,'event.created','event',pg_temp.ident(n) from generate_series(11,16) n;
insert into dev_event_sessions(id,event_id,starts_at,ends_at)
  select pg_temp.ident(n+10),pg_temp.ident(n),(date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')+interval '4 days 16 hours',
    now()+interval '6 days' from generate_series(11,16) n;
create function pg_temp.enroll(n integer) returns void language sql as $$
  insert into reminder_rehearsal.dev_permit(event_id,session_id,owner_id,alternate_id,approval_reference,
    history_reference,valid_until) values(pg_temp.ident(n),pg_temp.ident(n+10),pg_temp.ident(1),pg_temp.ident(2),
    'fixture approval','verified history',now()+interval '12 days')
$$;
create function pg_temp.act(n int, actor int, op text, v int default null, h int default null,
  start_time timestamptz default null) returns jsonb language sql as $$
  select dev_reminder_rehearsal(pg_temp.ident(n),pg_temp.ident(actor),op,v,start_time,h)
$$;
create temp table audit_baseline on commit drop as
  select jsonb_agg(to_jsonb(a) order by id) original from dev_admin_audit_log a
    where entity_id in (pg_temp.ident(11),pg_temp.ident(12));
grant select on pg_temp.audit_baseline to service_role;
-- Race fixture boundary.
select pg_temp.enroll(11),pg_temp.enroll(12);

-- Ordinary events retain their normal lifecycle. Neither a withdrawn publication
-- nor old administrator evidence may be mistaken for a never-published draft.
update dev_events set attendance_status='open' where id=pg_temp.ident(16);
update dev_events set attendance_status='closed' where id=pg_temp.ident(16);
do $$ begin
  if exists (select from reminder_rehearsal.dev_visibility where event_id=pg_temp.ident(16))
    then raise exception 'unprotected draft retained a guard marker'; end if;
end $$;
update dev_events set publication_status='published' where id=pg_temp.ident(13);
update dev_events set publication_status='draft' where id=pg_temp.ident(13);
insert into dev_admin_audit_log(actor_type,action,entity_type,entity_id,details)
  values('admin','event.publication_changed','event',pg_temp.ident(14),'{"status":"published"}');
do $eligibility$
begin
  begin
    delete from dev_admin_audit_log where entity_id=pg_temp.ident(16);
    perform pg_temp.enroll(16);
    raise exception 'missing creation history';
  exception when raise_exception then if sqlerrm <> 'ineligible rehearsal' then raise; end if; end;
  begin perform pg_temp.enroll(13); raise exception 'publication history ignored';
    exception when unique_violation then null; end;
  begin perform pg_temp.enroll(14); raise exception 'older audit ignored';
    exception when raise_exception then if sqlerrm <> 'ineligible rehearsal' then raise; end if; end;
  begin perform pg_temp.enroll(15); raise exception 'open registration';
    exception when no_data_found then null; end;
  begin
    insert into reminder_rehearsal.dev_permit(event_id,session_id,owner_id,approval_reference,history_reference,valid_until)
      values(pg_temp.ident(16),pg_temp.ident(26),pg_temp.ident(1),'','fixture',now()+interval '1 day');
    raise exception 'blank approval';
  exception when check_violation then null; end;
  if exists(select from reminder_rehearsal.dev_visibility where event_id=pg_temp.ident(16))
    then raise exception 'failed authorization left protection'; end if;
  if pg_temp.act(16,1,'view') is not null or pg_temp.act(11,4,'view') is not null
    or pg_temp.act(11,3,'start',1) is not null or pg_temp.act(11,2,'start',1) is not null
    or pg_temp.act(11,1,'simulate',1,24) is not null or pg_temp.act(11,1,'publish',1) is not null
    then raise exception 'unapproved access'; end if;
end $eligibility$;

create function pg_temp.protected(n int) returns void language plpgsql as $$
begin
  begin
    update dev_events set publication_status='published',published_at=now() where id=pg_temp.ident(n);
    raise exception 'published a protected draft';
  exception when check_violation then null; end;
  begin
    update dev_events set attendance_status='open' where id=pg_temp.ident(n);
    raise exception 'registration opened';
  exception when check_violation then null; end;
end $$;
set local role service_role;
select pg_temp.protected(11);
do $flow$
declare
  initial timestamptz := (pg_temp.act(11,1,'view')->>'start')::timestamptz;
  result jsonb;
begin
  if pg_temp.act(11,1,'start',1)->>'version' is distinct from '2' or
     pg_temp.act(12,1,'start',1)->>'version' is distinct from '2' then raise exception 'scope collision'; end if;
  if pg_temp.act(11,1,'simulate',2,null) is not null or pg_temp.act(11,1,'simulate',2,12) is not null
    or pg_temp.act(11,1,'delay',2,24) is null or pg_temp.act(11,1,'delay',3,2) is not null
     or pg_temp.act(11,1,'simulate',3,24)->>'simulationOnly' is distinct from 'true'
     or pg_temp.act(11,1,'simulate',3,24) is not null or pg_temp.act(11,1,'simulate',4,24) is not null
     or pg_temp.act(12,1,'simulate',2,24) is null then raise exception 'duplicate or shared slot'; end if;
  result:=pg_temp.act(11,1,'view');
  if (result#>>'{receipts,0,due}')::timestamptz is distinct from initial-interval '23 hours'
    or result#>>'{receipts,0,simulationOnly}' is distinct from 'true'
    or result#>'{receipts,0}' ? 'actor_id' then raise exception 'bad projection'; end if;
  if pg_temp.act(11,1,'reschedule',4,null,initial+interval '1 day') is null
    or (pg_temp.act(11,1,'view')#>>'{slots,0,due}')::timestamptz is distinct from initial
    or pg_temp.act(11,1,'simulate',4,2) is not null
    or pg_temp.act(11,1,'offer',5) is null or pg_temp.act(11,1,'simulate',6,2) is not null
    or pg_temp.act(11,1,'accept',6) is not null or pg_temp.act(11,2,'accept',6) is null
    or pg_temp.act(11,1,'simulate',7,2) is not null or pg_temp.act(11,2,'simulate',7,2) is null
    or pg_temp.act(11,2,'cancel',8) is null then raise exception 'handoff'; end if;
  perform pg_temp.protected(11);
  if pg_temp.act(11,2,'restore',9) is not null or pg_temp.act(11,1,'restore',8) is not null
    or pg_temp.act(11,1,'restore',9)->>'version' is distinct from '10'
    or pg_temp.act(11,1,'simulate',10,2) is not null or pg_temp.act(11,1,'release',10) is not null
    or pg_temp.act(11,1,'reschedule',10,null,initial) is null or pg_temp.act(11,1,'simulate',11,24) is not null
    or pg_temp.act(11,1,'cancel',11) is null then raise exception 'restore replay'; end if;
end $flow$;
reset role;
-- The ordinary admin dashboard uses service_role SELECT * including details.
-- Compare entire rows, not just the action name, with the before-enrollment feed.
create function pg_temp.check_private() returns void language plpgsql as $$
begin
  if pg_temp.act(11,3,'view') is not null or pg_temp.act(12,3,'view') is not null then
    raise exception 'unappointed administrator can reconstruct the rehearsal';
  end if;
  if (select jsonb_agg(to_jsonb(a) order by id) from dev_admin_audit_log a
      where entity_id in (pg_temp.ident(11),pg_temp.ident(12))) is distinct from
      (select original from pg_temp.audit_baseline) then raise exception 'ordinary feed changed'; end if;
  begin
    perform * from reminder_rehearsal.dev_audit;
    raise exception 'private history accessible via service client';
  exception when insufficient_privilege then null; end;
end $$;
set local role service_role;
select pg_temp.check_private();
reset role;
update dev_admin_users set active=false where user_id=pg_temp.ident(1);
do $$ begin
  if pg_temp.act(11,1,'release',12) is not null or pg_temp.act(12,1,'view') is not null
    then raise exception 'inactive administrator'; end if;
end $$;
update dev_admin_users set active=true where user_id=pg_temp.ident(1);
savepoint revoke_permit;
update reminder_rehearsal.dev_permit set revoked_at=clock_timestamp() where event_id=pg_temp.ident(12);
set local role service_role;
select pg_temp.check_private();
do $$ begin
  if pg_temp.act(12,1,'view') is distinct from '{"expired":true,"version":3,"simulationOnly":true}'::jsonb
    or pg_temp.act(12,2,'view') is not null then raise exception 'revoked plan disclosed'; end if;
end $$;
rollback to revoke_permit;
update reminder_rehearsal.dev_permit set valid_until=now()-interval '1 second' where event_id=pg_temp.ident(12);
select pg_temp.protected(12);
set local role service_role;
select pg_temp.check_private();
do $$ begin
  if pg_temp.act(12,1,'view') is distinct from '{"expired":true,"version":3,"simulationOnly":true}'::jsonb
    or pg_temp.act(12,2,'view') is not null then raise exception 'expired plan disclosed'; end if;
end $$;
reset role;

set local role anon;
do $$ begin
  if exists(select from dev_events where id in (pg_temp.ident(11),pg_temp.ident(12)))
    or exists(select from dev_event_sessions where event_id in (pg_temp.ident(11),pg_temp.ident(12)))
    then raise exception 'public leak'; end if;
end $$;
reset role;
savepoint release_rollback;
select pg_temp.act(11,1,'release',12);
rollback to release_rollback;
select pg_temp.protected(11);
do $finish$
begin
  if pg_temp.act(12,1,'simulate',3,2) is not null or pg_temp.act(12,1,'restore',3) is not null
    or pg_temp.act(12,2,'release',3) is not null or pg_temp.act(12,1,'release',3) is null
    or pg_temp.act(11,1,'release',12) is null or pg_temp.act(11,1,'restore',12) is not null
    then raise exception 'expiry or release'; end if;
  if (select count(*) from reminder_rehearsal.dev_audit where action='release'
    and actor_type='admin' and actor_id=pg_temp.ident(1)::text
    and event_id in (pg_temp.ident(11),pg_temp.ident(12)))<>2
    or (select count(*) from reminder_rehearsal.dev_audit where event_id=pg_temp.ident(11))<>13
    or (select count(*) from reminder_rehearsal.dev_audit where event_id=pg_temp.ident(12))<>4
    or not exists(select from reminder_rehearsal.dev_audit where event_id=pg_temp.ident(11)
      and version=7 and action='accept' and actor_id=pg_temp.ident(2)::text)
    or exists(select from dev_admin_audit_log where entity_id in (pg_temp.ident(11),pg_temp.ident(12))
      and (action<>'event.created' or details<>'{}'::jsonb))
    or exists(select from dev_events where id in (pg_temp.ident(11),pg_temp.ident(12))
       and (publication_status<>'draft' or published_at is not null or attendance_status<>'closed'))
    or exists(select from dev_event_sessions where id in (pg_temp.ident(21),pg_temp.ident(22))
       and starts_at<>(((now() at time zone 'UTC')::date+time '16:00') at time zone 'UTC')+interval '4 days')
    or exists(select from dev_event_reminder_pilots where event_id in (pg_temp.ident(11),pg_temp.ident(12)))
    or exists(select from dev_event_reminder_receipts where event_id in (pg_temp.ident(11),pg_temp.ident(12)))
    or exists(select from dev_event_delivery_grants where event_id in (pg_temp.ident(11),pg_temp.ident(12)))
    then raise exception 'missing audit or live effect'; end if;
end $finish$;
set local role service_role;
select pg_temp.check_private();
reset role;
-- Only a new, separate action after explicit release can publish.
update dev_events set publication_status='published' where id=pg_temp.ident(11);
rollback;
