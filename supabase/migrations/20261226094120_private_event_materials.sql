-- Pilot grants are provisioned out of band by a trusted operator. No default
-- grant, admin fallback, client-readable table or Storage URL. Retire a grant
-- by disabling it, never transfer it with its materials to another reviewer.
do $migration$
declare
  prefix text;
  relation text;
begin
  perform set_config('lock_timeout', '3s', true);
  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace($ddl$
      create table public.@event_material_grants (
        id uuid primary key default gen_random_uuid(),
        event_id uuid not null references public.@events(id),
        lead_id uuid not null references auth.users(id),
        reviewer_id uuid not null references auth.users(id),
        authority_reference text not null check (btrim(authority_reference) <> ''),
        disabled_at timestamptz,
        unique (id, lead_id, reviewer_id, event_id)
      );
      create unique index on public.@event_material_grants(event_id) where disabled_at is null;

      -- Immutable submissions. Only the payload is scrubbed at expiry.
      create table public.@event_materials (
        id uuid primary key,
        grant_id uuid not null,
        lead_id uuid not null,
        reviewer_id uuid not null,
        event_id uuid not null,
        foreign key (grant_id, lead_id, reviewer_id, event_id)
          references public.@event_material_grants(id, lead_id, reviewer_id, event_id),
        kind text not null check (kind in ('photo','anonymous_feedback','venue_record')),
        payload jsonb,
        confirmed_at timestamptz not null default now(),
        previewed_at timestamptz,
        accepted_at timestamptz,
        revoked_at timestamptz,
        cleared_at timestamptz,
        check ((payload is null) = (cleared_at is not null))
      );
      create index on public.@event_materials(grant_id, confirmed_at);
      create table public.@event_material_audit (
        id uuid primary key default gen_random_uuid(),
        material_id uuid not null references public.@event_materials(id),
        actor_id uuid,
        action text not null check (action in ('submit','preview','accept','revoke','clear')),
        recorded_at timestamptz not null default now(),
        check ((action = 'clear') = (actor_id is null))
      );
    $ddl$, '@', prefix);
    foreach relation in array array['event_material_grants','event_materials','event_material_audit'] loop
      execute format('alter table public.%I enable row level security', prefix || relation);
      execute format('revoke all on public.%I from public, anon, authenticated, service_role', prefix || relation);
    end loop;

    -- Only the server may supply the verified Auth user ID. Lock the current
    -- grant and material through the access decision and audit insert.
    execute replace($ddl$
      create function public.@event_material_action(
        p_event uuid, p_actor uuid, p_action text, p_grant uuid default null, p_id uuid default null,
        p_kind text default null, p_payload jsonb default null, p_confirmed boolean default false
      ) returns jsonb language plpgsql security definer set search_path = '' as $fn$
      declare
        access_row public.@event_material_grants%rowtype;
        item public.@event_materials%rowtype;
        result jsonb := '{"ok":true}';
      begin
        select * into access_row from public.@event_material_grants
          where event_id=p_event and disabled_at is null and p_actor in (lead_id,reviewer_id)
          for share;
        if not found then return null; end if;

        if p_action='list' then
          return jsonb_build_object('grant',access_row.id,
            'title',(select title from public.@events where id=p_event),
            'lead',p_actor=access_row.lead_id,'reviewer',p_actor=access_row.reviewer_id,
            'items',coalesce((select jsonb_agg(jsonb_build_object(
              'id',id,'kind',kind,'confirmedAt',confirmed_at,'acceptedAt',accepted_at,
              'revoked',revoked_at is not null,'expired',cleared_at is not null or
                coalesce(accepted_at + interval '720 hours' <= clock_timestamp(),false)
            ) order by confirmed_at desc) from public.@event_materials where grant_id=access_row.id),'[]'::jsonb));
        end if;
        if p_grant is distinct from access_row.id or p_id is null then return null; end if;
        if p_action='submit' then
          if p_actor<>access_row.lead_id or p_confirmed is not true
            or jsonb_typeof(p_payload) is distinct from 'object'
            or octet_length(p_payload::text)>1500000
            or nullif(btrim(p_payload->>'facts'),'') is null
            or nullif(btrim(p_payload->>'permission'),'') is null
            or nullif(btrim(p_payload->>'evidence'),'') is null then return null; end if;
          insert into public.@event_materials(id,grant_id,event_id,lead_id,reviewer_id,kind,payload)
            values(p_id,access_row.id,p_event,p_actor,access_row.reviewer_id,p_kind,p_payload)
            on conflict(id) do nothing;
          if not found then
            -- A retry may acknowledge the same live submission, never replace it.
            return (select result from public.@event_materials where id=p_id and grant_id=access_row.id
              and kind=p_kind and payload=p_payload and revoked_at is null and accepted_at is null);
          end if;
        else
          select * into item from public.@event_materials
            where id=p_id and grant_id=access_row.id for update;
          if not found then return null; end if;
          if p_action='revoke' then
            if item.revoked_at is not null then return result; end if;
            update public.@event_materials set revoked_at=clock_timestamp() where id=p_id;
          elsif p_actor<>access_row.reviewer_id or item.revoked_at is not null or item.payload is null
            or item.accepted_at + interval '720 hours' <= clock_timestamp() then
            return null;
          elsif p_action='check' then
            -- Open-view heartbeat. No payload, no preview credit.
            return result;
          elsif p_action='preview' then
            update public.@event_materials set previewed_at=clock_timestamp() where id=p_id;
            result := item.payload;
          elsif p_action='accept' and item.previewed_at is not null and p_confirmed is true then
            if item.accepted_at is not null then return result; end if;
            update public.@event_materials set accepted_at=clock_timestamp() where id=p_id;
          else
            return null;
          end if;
        end if;
        insert into public.@event_material_audit(material_id,actor_id,action) values(p_id,p_actor,p_action);
        return result;
      end
      $fn$;
      revoke all on function public.@event_material_action(uuid,uuid,text,uuid,uuid,text,jsonb,boolean)
        from public, anon, authenticated;
      grant execute on function public.@event_material_action(uuid,uuid,text,uuid,uuid,text,jsonb,boolean)
        to service_role;

      create function public.@clear_expired_event_materials() returns void
        language sql security invoker set search_path = '' as $clear$
          with expired as (
            update public.@event_materials set payload=null,cleared_at=clock_timestamp()
              where cleared_at is null and accepted_at + interval '720 hours' <= now()
              returning id
          )
          insert into public.@event_material_audit(material_id,action) select id,'clear' from expired;
        $clear$;
      revoke all on function public.@clear_expired_event_materials() from public, anon, authenticated, service_role;
    $ddl$, '@', prefix);
  end loop;
end
$migration$;

-- Extend the existing daily maintenance call. No new schedule or backfill.
create or replace function public.run_retention_maintenance()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.dev_run_retention_maintenance();
  perform public.prod_run_retention_maintenance();
  perform public.dev_clear_expired_event_materials();
  perform public.prod_clear_expired_event_materials();
end;
$$;
