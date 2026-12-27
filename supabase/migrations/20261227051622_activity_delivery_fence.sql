-- An intake receipt is not a permit. Never issue a second permit, even after
-- timeout, restart, cancellation or an ambiguous provider response.
do $migration$
declare
  prefix text;
begin
  perform set_config('lock_timeout','3s',true);
  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace($ddl$
      -- Separate operator-only grant. No existing receipt is opted in by migration.
      create table public.@event_delivery_grants (
        id uuid primary key default gen_random_uuid(),
        event_id uuid not null references public.@event_reminder_pilots(event_id),
        lead_link_id uuid not null,
        sender_id text not null,
        bot_user_id text not null check (bot_user_id ~ '^[UW][A-Z0-9]+$'),
        authorization_reference text not null check (btrim(authorization_reference) <> ''),
        granted_at timestamptz not null default clock_timestamp(),
        valid_until timestamptz not null check (valid_until > granted_at),
        revoked_at timestamptz,
        last_claimed_at timestamptz
      );
      create unique index on public.@event_delivery_grants(event_id) where revoked_at is null;

      create table public.@event_delivery_attempts (
        receipt_id uuid primary key references public.@event_reminder_receipts(receipt_id),
        attempt_id uuid not null unique default gen_random_uuid(),
        grant_id uuid not null references public.@event_delivery_grants(id),
        sender_id text not null,
        bot_user_id text not null,
        lead_id text not null,
        verified_at timestamptz not null,
        claimed_at timestamptz not null,
        not_after timestamptz not null,
        check (lead_id <> bot_user_id),
        check (verified_at between claimed_at - interval '5 seconds' and claimed_at),
        check (not_after > claimed_at and not_after <= claimed_at + interval '3 seconds')
      );
      create index on public.@event_delivery_attempts(grant_id);
      alter table public.@event_delivery_grants enable row level security;
      alter table public.@event_delivery_attempts enable row level security;
      revoke all on public.@event_delivery_grants, public.@event_delivery_attempts
        from public, anon, authenticated, service_role;
      grant select, update(last_claimed_at) on public.@event_delivery_grants to service_role;
      grant select, insert on public.@event_delivery_attempts to service_role;
      grant update(provider_reference) on public.@event_reminder_receipts to service_role;

      -- Intake normally rejects pending rows when a pilot changes. Once handed
      -- off, an in-flight write is uncertain. Preserve it for evidence only.
      create function public.@protect_delivery_receipt() returns trigger
      language plpgsql security invoker set search_path = '' as $protect$
      begin
        if old.status = 'accepted' and new.status = 'rejected' and exists (
          select from public.@event_delivery_attempts where receipt_id = old.receipt_id
        ) then return null; end if;
        return new;
      end
      $protect$;
      create trigger protect_delivery_receipt before update of status on public.@event_reminder_receipts
        for each row execute function public.@protect_delivery_receipt();

      create function public.@activity_delivery(p_caller text,p_digest text,p_action text,p_input jsonb)
      returns jsonb language plpgsql security invoker set search_path = '' as $rpc$
      declare
        pilot public.@event_reminder_pilots%rowtype;
        item public.@event_reminder_receipts%rowtype;
        permission public.@event_delivery_grants%rowtype;
        attempt public.@event_delivery_attempts%rowtype;
        intake_digest text;
        checked jsonb;
        instant timestamptz;
        deadline timestamptz;
        verified timestamptz;
        binding_expiry timestamptz;
        zone text;
        posted numeric;
        evidence text;
      begin
        if p_action is null or p_action not in ('claim','confirm') then return null; end if;
        select * into pilot from public.@event_reminder_pilots
          where event_id = (p_input->>'activityId')::uuid and workspace_id = p_input->>'workspaceId'
            and pilot_id = p_input->>'pilotId' and space_id = p_input->>'spaceId'
            and space_id ~ '^D[A-Z0-9]+$' and caller_id <> p_caller for update;
        if not found then return null; end if;
        perform 1 from public.@rein_service_callers
          where caller_id = p_caller and credential_hash = p_digest and status = 'enabled'
            and scopes = array['activity.delivery']
            and platform_allowlist = jsonb_build_array(jsonb_build_object('platform','slack','workspace_id',pilot.workspace_id))
            and channel_allowlist = jsonb_build_array(pilot.space_id) for share;
        if not found then return null; end if;
        select * into item from public.@event_reminder_receipts
          where receipt_id = (p_input->>'receiptId')::uuid and delivery_key = p_input->>'deliveryKey'
            and event_id = pilot.event_id for update;
        if not found or item.status = 'rejected' then return null; end if;
        select * into attempt from public.@event_delivery_attempts where receipt_id = item.receipt_id;

        if p_action = 'confirm' then
          -- A scoped sender attests an authenticated history match. Never mint a
          -- permit during reconciliation, even when the original lead has changed.
          if attempt.attempt_id is null or attempt.sender_id <> p_caller
            or attempt.attempt_id::text is distinct from p_input->>'attemptId'
            or attempt.attempt_id::text is distinct from p_input->>'clientMsgId'
            or attempt.lead_id is distinct from p_input->>'leadId'
            or attempt.bot_user_id is distinct from p_input->>'botUserId'
            or coalesce(p_input->>'messageTs','') !~ '^[0-9]{10}[.][0-9]{6}$' then return null; end if;
          posted := (p_input->>'messageTs')::numeric;
          if posted < extract(epoch from attempt.claimed_at) or posted >= extract(epoch from attempt.not_after)
            or posted > extract(epoch from clock_timestamp()) then return null; end if;
          evidence := 'slack:'||pilot.workspace_id||':'||pilot.space_id||':'||(p_input->>'messageTs');
          if item.status = 'delivered' then
            if item.provider_reference is distinct from evidence then return null; end if;
          else
            update public.@event_reminder_receipts set status = 'delivered',provider_reference = evidence
              where receipt_id = item.receipt_id and status = 'accepted';
            if not found then return null; end if;
          end if;
          return jsonb_build_object('ok',true,'deliveryKey',item.delivery_key,'receiptId',item.receipt_id,'status','delivered');
        end if;

        if attempt.attempt_id is not null or item.status <> 'accepted' or item.revision <> pilot.revision
          or item.lead_link_id <> pilot.lead_link_id or p_input->>'peerId' is distinct from p_input->>'leadId'
          or p_input->>'leadId' = p_input->>'botUserId' then return null; end if;
        select * into permission from public.@event_delivery_grants
          where event_id = pilot.event_id and lead_link_id = item.lead_link_id and revoked_at is null
            and sender_id = p_caller and bot_user_id = p_input->>'botUserId'
            and granted_at <= item.accepted_at for share;
        if not found then return null; end if;

        -- Reuse the identical lock-protected projection, approval, active role,
        -- schedule, snooze and key checks. The exact receipt already exists and
        -- is locked, so this cannot enqueue work or create another receipt.
        select credential_hash into intake_digest from public.@rein_service_callers
          where caller_id = pilot.caller_id for share;
        if not found then return null; end if;
        checked := public.@activity_reminder(pilot.caller_id,intake_digest,'dispatch',p_input);
        if checked->>'status' is distinct from 'accepted'
          or checked->>'receiptId' is distinct from item.receipt_id::text then return null; end if;
        select validity_expires_at into binding_expiry from public.@rein_platform_links where id = item.lead_link_id;
        select timezone into zone from public.@events where id = pilot.event_id;
        verified := to_timestamp((p_input->>'verifiedAt')::bigint / 1000.0);
        instant := clock_timestamp();
        deadline := date_trunc('milliseconds',least(instant + interval '3 seconds',item.expires_at,
          binding_expiry,pilot.valid_until,permission.valid_until,verified + interval '5 seconds'));
        if verified is null or binding_expiry is null or zone is null or instant < verified
          or instant < item.due_at or instant >= deadline
          or public.@reminder_allowed_at(instant,zone) <> instant
          or public.@reminder_allowed_at(deadline,zone) <> deadline then return null; end if;

        insert into public.@event_delivery_attempts(receipt_id,grant_id,sender_id,bot_user_id,lead_id,
          verified_at,claimed_at,not_after) values (item.receipt_id,permission.id,p_caller,permission.bot_user_id,
          p_input->>'leadId',verified,instant,deadline) on conflict (receipt_id) do nothing returning * into attempt;
        if not found then return null; end if;
        update public.@event_delivery_grants set last_claimed_at = instant where id = permission.id;
        return jsonb_build_object('ok',true,'deliveryKey',item.delivery_key,'receiptId',item.receipt_id,
          'attemptId',attempt.attempt_id,'notAfter',(extract(epoch from deadline)*1000)::bigint);
      end
      $rpc$;
      revoke all on function public.@protect_delivery_receipt(), public.@activity_delivery(text,text,text,jsonb)
        from public, anon, authenticated;
      grant execute on function public.@protect_delivery_receipt(), public.@activity_delivery(text,text,text,jsonb)
        to service_role;
    $ddl$,'@',prefix);
  end loop;
end
$migration$;
