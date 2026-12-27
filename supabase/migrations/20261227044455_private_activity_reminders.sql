-- No enrollment, provider, schedule or change to existing event rows. Trusted
-- operators provision one specific session and private space per pilot event.
do $migration$
declare
  prefix text;
  relation text;
  signature text;
begin
  perform set_config('lock_timeout','3s',true);
  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace($ddl$
      create table public.@event_reminder_pilots (
        event_id uuid primary key references public.@events(id),
        session_id uuid not null,
        workspace_id text not null check (workspace_id ~ '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$'),
        pilot_id text not null check (pilot_id ~ '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$'),
        space_id text not null check (space_id ~ '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$'),
        unique (workspace_id, space_id),
        caller_id text not null,
        private_space_reference text not null check (btrim(private_space_reference) <> ''),
        approval_reference text check (btrim(approval_reference) <> ''),
        -- Pin the exact verified binding, not just a reusable Slack ID.
        lead_link_id uuid not null,
        lead_contact_id uuid not null,
        approved_publication timestamptz,
        accepted_link_id uuid,
        consent_reference text check (btrim(consent_reference) <> ''),
        state text not null default 'paused' check (state in ('paused','active','handoff_pending','cancelled','completed')),
        valid_until timestamptz not null,
        revision bigint not null default 1 check (revision between 1 and 9007199254740991),
        projection text,
        delayed_hours integer check (delayed_hours in (24,2)),
        delay_id uuid unique,
        delay_starts_at timestamptz,
        delay_timezone text,
        delay_lead_id text,
        check (num_nonnulls(delayed_hours,delay_id,delay_starts_at,delay_timezone,delay_lead_id) in (0,5)),
        check (state <> 'active' or (approved_publication is not null and approval_reference is not null and consent_reference is not null
          and accepted_link_id is not null and accepted_link_id = lead_link_id))
      );

      create table public.@event_reminder_receipts (
        delivery_key text primary key check (delivery_key ~ '^[0-9a-f]{64}$'),
        receipt_id uuid not null unique default gen_random_uuid(),
        event_id uuid not null references public.@event_reminder_pilots(event_id),
        revision bigint not null,
        lead_link_id uuid not null,
        hours integer not null check (hours in (24,2)),
        starts_at timestamptz not null,
        due_at timestamptz not null,
        expires_at timestamptz not null,
        accepted_at timestamptz not null,
        status text not null default 'accepted' check (status in ('accepted','rejected','delivered')),
        provider_reference text unique,
        check (accepted_at >= due_at and accepted_at < expires_at and expires_at <= starts_at),
        check ((status = 'delivered') = (provider_reference is not null)),
        check (btrim(provider_reference) <> ''),
        unique (event_id,starts_at,hours)
      );

      create function public.@reminder_change() returns trigger
      language plpgsql security invoker set search_path = '' as $guard$
      begin
        if tg_op = 'UPDATE' then
          if (old.event_id,old.workspace_id,old.pilot_id,old.space_id,old.caller_id,old.session_id)
            is distinct from (new.event_id,new.workspace_id,new.pilot_id,new.space_id,new.caller_id,new.session_id)
            or old.state in ('cancelled','completed') and new.state <> old.state
            or old.delay_id is not null and (new.delay_id,new.delayed_hours,new.delay_starts_at,new.delay_timezone,new.delay_lead_id)
              is distinct from (old.delay_id,old.delayed_hours,old.delay_starts_at,old.delay_timezone,old.delay_lead_id) then
            raise exception 'Immutable reminder binding';
          end if;
          if (old.lead_link_id, old.lead_contact_id) is distinct from (new.lead_link_id, new.lead_contact_id) and
            (new.state <> 'handoff_pending' or new.accepted_link_id is not null or new.consent_reference is not null) then
            raise exception 'Handoff requires fresh acceptance';
          end if;
          new.revision := old.revision + 1;
          update public.@event_reminder_receipts set status = 'rejected'
            where event_id = old.event_id and status = 'accepted';
        end if;
        insert into public.@admin_audit_log(actor_type,actor_id,action,entity_type,entity_id,details)
          values ('system',current_user,'event.reminder_changed','event',new.event_id,
            jsonb_build_object('revision',new.revision,'state',new.state,'link',new.lead_link_id,
              'delay',new.delay_id,'pilot',new.pilot_id,'caller',new.caller_id));
        return new;
      end
      $guard$;
      create trigger reminder_change before insert or update on public.@event_reminder_pilots
        for each row execute function public.@reminder_change();

      -- Local quiet time is evaluated after subtracting elapsed hours, and again after a delay.
      create function public.@reminder_allowed_at(t timestamptz, zone text)
      returns timestamptz language sql stable strict security invoker set search_path = '' as $allowed$
        select case when local_time::time >= time '21:00' then (local_time::date + 1 + time '09:00') at time zone zone
                    when local_time::time < time '09:00' then (local_time::date + time '09:00') at time zone zone
                    else t end from (select t at time zone zone as local_time) z
      $allowed$;

      create function public.@activity_reminder(p_caller text,p_digest text,p_action text,p_input jsonb)
      returns jsonb language plpgsql security invoker set search_path = '' as $rpc$
      declare
        pilot public.@event_reminder_pilots%rowtype;
        receipt public.@event_reminder_receipts%rowtype;
        event_row record;
        lead record;
        snapshot jsonb;
        schedule_key text;
        source_key text;
        activity_key text;
        slot integer;
        due timestamptz;
        expiry timestamptz;
        instant timestamptz;
        delay jsonb;
        effective_state text;
      begin
        if p_action is null or p_action not in ('snapshot','receipt','dispatch','snooze') then return null; end if;
        select * into pilot from public.@event_reminder_pilots
          where event_id = (p_input->>'activityId')::uuid and event_id::text = p_input->>'activityId'
            and workspace_id = p_input->>'workspaceId' and pilot_id = p_input->>'pilotId'
            and caller_id = p_caller for update;
        if not found then return null; end if;

        perform 1 from public.@rein_service_callers
          where caller_id = pilot.caller_id and credential_hash = p_digest and status = 'enabled'
            and scopes = array['activity.reminders']
            and platform_allowlist = jsonb_build_array(jsonb_build_object('platform','slack','workspace_id',pilot.workspace_id))
            and channel_allowlist ? pilot.space_id and not channel_allowlist ? '*'
          for share;
        if not found or pilot.valid_until <= clock_timestamp() then return null; end if;

        -- Receipt reconciliation is read-only and must survive cancellation or session removal.
        if p_action = 'receipt' then
          select * into receipt from public.@event_reminder_receipts
            where delivery_key = p_input->>'deliveryKey' and event_id = pilot.event_id;
          if not found then return null; end if;
          return jsonb_build_object('ok',true,'deliveryKey',receipt.delivery_key,
            'receiptId',receipt.receipt_id,'status',receipt.status);
        end if;

        select e.publication_status,e.published_at,e.timezone,s.starts_at,s.xmin::text as session_version,e.xmin::text as event_version
          into event_row from public.@events e join public.@event_sessions s on s.event_id = e.id
          where e.id = pilot.event_id and s.id = pilot.session_id for share of e,s;
        if not found then return null; end if;
        select l.platform_user_id as uid, l.validity_expires_at, l.xmin::text as link_version,
          c.xmin::text as role_version, l.contact_id into lead from public.@rein_platform_links l
          join public.@contributors c on c.contact_id = l.contact_id and c.status = 'active'
          join public.@community_contacts m on m.id = l.contact_id and m.deleted_at is null
          where l.id = pilot.lead_link_id and l.contact_id = pilot.lead_contact_id and l.platform = 'slack' and l.platform_workspace_id = pilot.workspace_id
            and l.status = 'verified' and l.verified_at <= clock_timestamp()
            and l.platform_user_id ~ '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$' for share of l,c,m;
        instant := clock_timestamp();
        effective_state := case
          when pilot.state in ('cancelled','completed') then pilot.state
          when event_row.publication_status = 'cancelled' then 'cancelled'
          when event_row.publication_status = 'archived' or event_row.starts_at <= instant then 'completed'
          when pilot.state = 'handoff_pending' then 'handoff_pending'
          when event_row.publication_status <> 'published' or pilot.state <> 'active'
            or event_row.published_at is distinct from pilot.approved_publication or event_row.published_at > instant
            or lead.uid is null or lead.validity_expires_at <= instant or pilot.valid_until <= instant then 'paused'
          else 'active' end;
        schedule_key := jsonb_build_array(extract(epoch from event_row.starts_at),event_row.timezone,
          event_row.session_version,pilot.lead_link_id)::text;
        source_key := encode(sha256(convert_to(jsonb_build_array(effective_state,schedule_key,
          event_row.event_version,lead.link_version,lead.role_version,lead.contact_id)::text,'UTF8')),'hex');
        if pilot.projection is distinct from source_key then
          update public.@event_reminder_pilots set projection = source_key,
            state = case when effective_state in ('cancelled','completed') then effective_state else state end
            where event_id = pilot.event_id returning * into pilot;
        end if;

        snapshot := jsonb_build_object('ok',true,'activityId',pilot.event_id,'pilotId',pilot.pilot_id,
          'workspaceId',pilot.workspace_id,'revision',pilot.revision,'status',effective_state);
        if effective_state <> 'active' then
          if p_action = 'snapshot' then return snapshot; end if;
          return null;
        end if;
        if event_row.timezone <> 'UTC' and event_row.timezone not like '%/%' then return null; end if;
        if event_row.starts_at <> date_trunc('milliseconds',event_row.starts_at)
          or not exists (select from pg_timezone_names where name = event_row.timezone) then return null; end if;
        -- Preserve the original authorization across rescheduling and accepted handoffs.
        if pilot.delay_id is not null then
          delay := jsonb_build_object('id',pilot.delay_id,'hours',pilot.delayed_hours,'minutes',60,
            'authorized',true,'leadId',pilot.delay_lead_id,'timeZone',pilot.delay_timezone,
            'startsAt',to_char(pilot.delay_starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
        end if;
        if p_action = 'snapshot' then
          return snapshot || jsonb_build_object('leadId',lead.uid,'acceptedLeadId',lead.uid,
            'approved',true,'authorized',true,'activeContributor',true,'spaceId',pilot.space_id,
            'timeZone',event_row.timezone,'startsAt',to_char(event_row.starts_at at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'snooze',delay);
        end if;
        slot := (p_input->>'hours')::integer;
        if slot is null or slot not in (24,2)
          or (p_input->>'revision')::bigint is distinct from pilot.revision
          or p_input->>'leadId' is distinct from lead.uid
          or p_input->>'spaceId' is distinct from pilot.space_id then return null; end if;
        due := public.@reminder_allowed_at(event_row.starts_at - make_interval(hours => slot),event_row.timezone);
        if p_action = 'snooze' then
          -- Operator-only approval of a specific verified request, never a machine operation.
          if current_user <> 'postgres' or pilot.delay_id is not null or p_input->>'minutes' is distinct from '60'
            or due >= event_row.starts_at or exists (select from public.@event_reminder_receipts
              where event_id = pilot.event_id and starts_at = event_row.starts_at and hours = slot)
            then return null; end if;
          perform 1 from public.@rein_ingress_assertions a
            join public.@rein_service_callers relay on relay.caller_id = a.caller_id
            where a.id = (p_input->>'requestId')::uuid and a.platform = 'slack'
              and a.platform_workspace_id = pilot.workspace_id and a.platform_channel_id = pilot.space_id
              and a.platform_user_id = lead.uid and a.expires_at > clock_timestamp() and a.consumed_at is null
              and relay.status = 'enabled' and 'ingress.relay' = any(relay.scopes)
            for share of a,relay;
          instant := clock_timestamp();
          if not found or instant > due or instant >= lead.validity_expires_at or instant >= pilot.valid_until
            then return null; end if;
          update public.@event_reminder_pilots set delay_id = (p_input->>'requestId')::uuid,
            delayed_hours = slot, delay_starts_at = event_row.starts_at, delay_timezone = event_row.timezone,
            delay_lead_id = lead.uid where event_id = pilot.event_id;
          return jsonb_build_object('ok',true);
        end if;
        if p_action is distinct from 'dispatch' then return null; end if;
        if pilot.delayed_hours = slot and pilot.delay_starts_at = event_row.starts_at
          and pilot.delay_timezone = event_row.timezone then
          due := public.@reminder_allowed_at(due + interval '1 hour', event_row.timezone);
        end if;
        expiry := least(due + interval '90 seconds', event_row.starts_at);
        -- The ID alphabet excludes quotes, spaces and escapes. Match JSON.stringify exactly.
        activity_key := encode(sha256(convert_to('["'||pilot.workspace_id||'","'||pilot.pilot_id
          ||'","'||pilot.event_id::text||'"]','UTF8')),'hex');
        if p_input->>'deliveryKey' is distinct from encode(sha256(convert_to('["'||activity_key||'",'
            ||(extract(epoch from event_row.starts_at)*1000)::bigint::text||','||slot::text||']','UTF8')),'hex')
          or (p_input->>'dueAt')::bigint is distinct from (extract(epoch from due)*1000)::bigint
          or (p_input->>'expiresAt')::bigint is distinct from (extract(epoch from expiry)*1000)::bigint
          then return null; end if;
        select * into receipt from public.@event_reminder_receipts
          where delivery_key = p_input->>'deliveryKey' and event_id = pilot.event_id;
        if receipt.receipt_id is null then
          instant := clock_timestamp();
          if instant < due or instant >= expiry or instant >= pilot.valid_until or instant >= lead.validity_expires_at
            or public.@reminder_allowed_at(instant,event_row.timezone) <> instant then return null; end if;
          insert into public.@event_reminder_receipts(delivery_key,event_id,revision,lead_link_id,
            hours,starts_at,due_at,expires_at,accepted_at)
            values (p_input->>'deliveryKey',pilot.event_id,pilot.revision,pilot.lead_link_id,
              slot,event_row.starts_at,due,expiry,instant) returning * into receipt;
        end if;
        return jsonb_build_object('ok',true,'deliveryKey',receipt.delivery_key,
          'receiptId',receipt.receipt_id,'status',receipt.status);
      end
      $rpc$;
    $ddl$,'@',prefix);

    foreach relation in array array['event_reminder_pilots','event_reminder_receipts'] loop
      execute format('alter table public.%I enable row level security',prefix || relation);
      execute format('revoke all on public.%I from public, anon, authenticated, service_role',prefix || relation);
    end loop;
    execute replace($grants$
      grant select, update (projection,state) on public.@event_reminder_pilots to service_role;
      grant select, insert, update (status) on public.@event_reminder_receipts to service_role;
    $grants$,'@',prefix);
    foreach signature in array array['reminder_change()', 'reminder_allowed_at(timestamptz,text)',
      'activity_reminder(text,text,text,jsonb)'] loop
      execute format('revoke all on function public.%s from public, anon, authenticated',prefix || signature);
      execute format('grant execute on function public.%s to service_role',prefix || signature);
    end loop;
  end loop;
end
$migration$;
