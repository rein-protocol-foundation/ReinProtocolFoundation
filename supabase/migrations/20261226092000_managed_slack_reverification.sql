-- A grant opens a short verification window. It never authorizes a read as a member.
begin;
set local lock_timeout = '3s';
do $migration$
declare
  prefix text;
  ddl text := $ddl$
alter table public.{p}rein_link_sessions add column opening_assertion_hash text;
alter table public.{p}rein_ingress_assertions add column event_at timestamptz;

create table public.{p}rein_slack_recoveries (
  id uuid primary key default gen_random_uuid(),
  previous_link_id uuid not null,
  revoked_snapshot jsonb not null,
  target_contact_id uuid not null,
  target_identity_id uuid not null,
  target_email_hash text not null,
  approved_by uuid not null,
  reason text not null check (length(btrim(reason)) between 10 and 500),
  opened_at timestamptz not null,
  expires_at timestamptz not null,
  completed_at timestamptz,
  new_link_id uuid unique,
  check ((completed_at is null) = (new_link_id is null))
);
create index on public.{p}rein_slack_recoveries(previous_link_id, opened_at desc);
alter table public.{p}rein_slack_recoveries enable row level security;
revoke all on public.{p}rein_slack_recoveries from public, anon, authenticated, service_role;

-- Lock both contacts in a stable order. Role administration locks the same contact.
-- A registered owner cannot be displaced. For a deleted or identifier-less source,
-- only an independently registered, unprivileged manual identity can be selected.
create function public.{p}rein_recovery_target(old_id uuid, target_id uuid)
returns uuid language plpgsql set search_path = public, pg_temp as $fn$
declare
  identity_id uuid;
begin
  perform 1 from public.{p}community_contacts c where c.id in (old_id,target_id) order by c.id for update;
  if old_id <> target_id and exists (
    select 1 from public.{p}community_contacts c
    join public.{p}contact_identities i on i.contact_id = c.id
    where c.id = old_id and c.deleted_at is null
  ) then return null; end if;
  if public.{p}rein_mvp_is_current_director(target_id)
     or exists (select 1 from public.{p}contributors where contact_id = target_id and status = 'active')
     or exists (select 1 from public.{p}rein_platform_links
                 where contact_id = target_id and platform = 'slack' and status = 'verified')
     or exists (select 1 from public.{p}admin_users a join public.{p}contact_identities i
                 on lower(a.email) = i.normalized_value and i.identity_kind = 'email'
                 where a.active and i.contact_id = target_id)
  then return null; end if;
  select i.id into strict identity_id from public.{p}contact_identities i
    join public.{p}community_contacts c on c.id = i.contact_id
   where i.contact_id = target_id and i.identity_kind = 'email' and c.deleted_at is null
     and (old_id = target_id or c.first_source = 'manual') for share of i;
  return identity_id;
exception when no_data_found or too_many_rows then return null;
end;
$fn$;
revoke all on function public.{p}rein_recovery_target(uuid,uuid) from public, anon, authenticated, service_role;

create function public.{p}admin_open_slack_recovery(
  p_link_id uuid, p_expected_user text, p_target uuid, p_admin uuid, p_reason text, p_reviewed_email_hash text
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  previous public.{p}rein_platform_links%rowtype;
  target_identity uuid;
  opened timestamptz;
  grant_id uuid;
begin
  if p_reason is null or length(btrim(p_reason)) not between 10 and 500 then return false; end if;
  perform 1 from public.{p}admin_users where user_id = p_admin and active for share;
  if not found then return false; end if;
  select * into previous from public.{p}rein_platform_links where id = p_link_id
    and platform = 'slack' and platform_user_id = p_expected_user and status = 'revoked';
  if not found then return false; end if;

  -- Same tuple and contact locks, in the same order, as ordinary completion.
  perform pg_advisory_xact_lock(hashtextextended('slack:' || previous.platform_workspace_id || ':' || p_expected_user, 0));
  perform pg_advisory_xact_lock(hashtextextended('contact:slack:' || p_target::text, 0));
  select * into previous from public.{p}rein_platform_links where id = p_link_id
    and platform = 'slack' and platform_user_id = p_expected_user and status = 'revoked' for update;
  if not found or exists (select 1 from public.{p}rein_slack_recoveries
       where (previous_link_id = p_link_id or target_contact_id = p_target)
         and expires_at > clock_timestamp() and completed_at is null)
  then return false; end if;
  target_identity := public.{p}rein_recovery_target(previous.contact_id,p_target);
  if target_identity is null or not exists (
    select 1 from public.{p}contact_identities where id = target_identity
      and encode(sha256(convert_to(normalized_value,'UTF8')),'hex') = p_reviewed_email_hash
  ) then return false; end if;

  opened := clock_timestamp();
  update public.{p}rein_ingress_assertions set expires_at = opened
   where platform = 'slack' and platform_workspace_id = previous.platform_workspace_id
     and platform_user_id = p_expected_user and expires_at > opened;
  update public.{p}rein_link_sessions set state = 'cancelled', updated_at = opened,
         binding_code_hash = null, binding_code_expires_at = null
   where platform = 'slack' and platform_workspace_id = previous.platform_workspace_id
     and platform_user_id = p_expected_user and state in ('awaiting_email','email_verified');
  insert into public.{p}rein_slack_recoveries(previous_link_id, revoked_snapshot, target_contact_id,
    target_identity_id, target_email_hash, approved_by, reason, opened_at, expires_at)
  values (previous.id,to_jsonb(previous),p_target,target_identity,
          p_reviewed_email_hash,p_admin,btrim(p_reason),opened,opened + interval '30 minutes')
  returning id into grant_id;
  insert into public.{p}admin_audit_log(actor_type,actor_id,action,entity_type,entity_id,details)
  values ('admin',p_admin::text,'identity_link.recovery_opened','platform_link',previous.id,
          jsonb_build_object('recovery_id',grant_id,'target',p_target,'reason',btrim(p_reason)));
  return true;
end;
$fn$;
revoke all on function public.{p}admin_open_slack_recovery(uuid,text,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.{p}admin_open_slack_recovery(uuid,text,uuid,uuid,text,text) to service_role;

-- Keep the established redemption function as the sole verifier of emailed codes.
-- Older callers still receive identity_revoked and cannot exercise a grant.
create function public.{p}rein_complete_verified_link(
  p_session_token_hash text, p_binding_code_hash text, p_validity interval,
  p_platform text, p_workspace_id text, p_platform_user_id text, p_actor_type text,
  p_assertion_hash text, p_reviewed_email_hash text
) returns table(ok boolean, reason text, contact_id uuid, platform text,
  platform_workspace_id text, platform_user_id text, link_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  previous public.{p}rein_platform_links%rowtype;
  approval public.{p}rein_slack_recoveries%rowtype;
  session_row public.{p}rein_link_sessions%rowtype;
  challenge public.{p}rein_link_email_challenges%rowtype;
  proof public.{p}rein_ingress_assertions%rowtype;
  result record;
  verified_time timestamptz;
  fresh_id uuid := gen_random_uuid();
begin
  perform pg_advisory_xact_lock(hashtextextended(p_platform || ':' || p_workspace_id || ':' || p_platform_user_id, 0));
  select l.* into previous from public.{p}rein_platform_links l
   where p_platform = 'slack' and l.platform = p_platform and l.platform_workspace_id = p_workspace_id
     and l.platform_user_id = p_platform_user_id and l.status = 'revoked';
  if not found then
    return query select * from public.{p}rein_complete_platform_link(p_session_token_hash,p_binding_code_hash,
      p_validity,p_platform,p_workspace_id,p_platform_user_id,p_actor_type);
    return;
  end if;

  -- Failure responses carry no old or target identity.
  ok := false; reason := 'identity_revoked';
  select r.* into approval from public.{p}rein_slack_recoveries r
   where r.previous_link_id = previous.id and r.completed_at is null
     and r.expires_at > clock_timestamp() order by r.opened_at desc limit 1 for update;
  if not found or approval.target_email_hash is distinct from p_reviewed_email_hash
     or approval.revoked_snapshot->>'contact_id' is distinct from previous.contact_id::text
     or (approval.revoked_snapshot->>'revoked_at')::timestamptz is distinct from previous.revoked_at
  then return next; return; end if;
  perform 1 from public.{p}admin_users where user_id = approval.approved_by and active for share;
  if not found then return next; return; end if;
  select s.* into session_row from public.{p}rein_link_sessions s
   where s.session_token_hash = p_session_token_hash and s.state = 'awaiting_email'
     and s.platform = p_platform and s.platform_workspace_id = p_workspace_id
     and s.platform_user_id = p_platform_user_id and s.created_at > approval.opened_at for update;
  if not found then return next; return; end if;

  select c.* into challenge from public.{p}rein_link_email_challenges c
   where c.session_id = session_row.id and c.outcome = 'pending' and c.delivery_method = 'email_code'
     and c.created_at >= session_row.created_at for update;
  if not found then return next; return; end if;
  -- An expired opening assertion is historical evidence only. Redemption always
  -- needs a different, live event from this caller after the latest challenge.
  select a.* into proof from public.{p}rein_ingress_assertions a
    join public.{p}rein_ingress_assertions start_event
      on start_event.assertion_token_hash = session_row.opening_assertion_hash
     and start_event.caller_id = a.caller_id and start_event.platform = a.platform
     and start_event.platform_workspace_id = a.platform_workspace_id
     and start_event.platform_user_id = a.platform_user_id
     and start_event.platform_channel_id = session_row.platform_channel_id
     and start_event.event_at > approval.opened_at
     and start_event.created_at > approval.opened_at and start_event.created_at <= session_row.created_at
     and start_event.expires_at > session_row.created_at and start_event.event_id <> a.event_id
   where a.assertion_token_hash = p_assertion_hash and a.caller_id = session_row.created_by_caller_id
     and a.platform = p_platform and a.platform_workspace_id = p_workspace_id
     and a.platform_user_id = p_platform_user_id and a.event_at > challenge.created_at
     and a.created_at > challenge.created_at
     and a.expires_at > clock_timestamp() for update of a;
  if not found then return next; return; end if;

  select * into result from public.{p}rein_complete_platform_link(p_session_token_hash,p_binding_code_hash,
    p_validity,p_platform,p_workspace_id,p_platform_user_id,p_actor_type);
  if result.reason is distinct from 'identity_revoked' then
    if not result.ok then reason := result.reason; return next; return; end if;
    raise exception 'unexpected recovery state';
  end if;
  if challenge.email_hash is distinct from approval.target_email_hash
     or result.link_id is distinct from previous.id or result.contact_id is distinct from previous.contact_id
     or not exists (select 1 from public.{p}rein_link_sessions s where s.id = session_row.id
                     and s.state = 'email_verified' and s.contact_id = approval.target_contact_id)
     or public.{p}rein_recovery_target(previous.contact_id,approval.target_contact_id)
        is distinct from approval.target_identity_id
  then reason := 'contact_conflict'; return next; return; end if;
  verified_time := clock_timestamp();
  if least(approval.expires_at,proof.expires_at,session_row.expires_at,challenge.code_expires_at) <= verified_time
  then reason := 'binding_expired'; return next; return; end if;

  -- Re-key so a delayed revoke against the old link cannot revoke its successor.
  -- The entire original row remains in the recovery record alongside its audit.
  update public.{p}rein_platform_links l set id = fresh_id, contact_id = approval.target_contact_id,
    platform_channel_id = session_row.platform_channel_id, status = 'verified',
    revoked_at = null, revoked_by = null, revoked_reason = null, verified_at = verified_time,
    created_at = verified_time, updated_at = verified_time, validity_expires_at = verified_time + p_validity,
    verified_by = 'website:email-reverified'
   where l.id = previous.id and l.status = 'revoked' and l.revoked_at = previous.revoked_at;
  if not found then raise exception 'stale recovery'; end if;
  update public.{p}rein_link_sessions set state = 'completed', completed_at = verified_time,
    binding_code_consumed_at = verified_time, updated_at = verified_time where id = session_row.id;
  -- No assertion or sibling session from the unlinked period inherits the new identity.
  update public.{p}rein_ingress_assertions a set expires_at = verified_time
   where a.platform = 'slack' and a.platform_workspace_id = p_workspace_id
     and a.platform_user_id = p_platform_user_id and a.expires_at > verified_time;
  update public.{p}rein_link_sessions s set state = 'cancelled', updated_at = verified_time,
         binding_code_hash = null, binding_code_expires_at = null
   where s.platform = 'slack' and s.platform_workspace_id = p_workspace_id
     and s.platform_user_id = p_platform_user_id and s.state in ('awaiting_email','email_verified');
  update public.{p}rein_slack_recoveries set completed_at = verified_time,new_link_id = fresh_id where id = approval.id;
  insert into public.{p}admin_audit_log(actor_type,actor_id,action,entity_type,entity_id,details)
  values ('agent',proof.caller_id,'identity_link.reverified','platform_link',fresh_id,
          jsonb_build_object('recovery_id',approval.id,'previous_link_id',previous.id,'session_id',session_row.id));
  return query select true,'linked'::text,approval.target_contact_id,p_platform,p_workspace_id,p_platform_user_id,fresh_id;
end;
$fn$;
revoke all on function public.{p}rein_complete_verified_link(text,text,interval,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.{p}rein_complete_verified_link(text,text,interval,text,text,text,text,text,text) to service_role;
$ddl$;
begin
  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace(ddl, '{p}', prefix);
  end loop;
end;
$migration$;
commit;
