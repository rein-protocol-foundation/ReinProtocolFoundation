-- Only synthetic USD cents. No event, proposal, ballot, funds or payment identifiers.
do $migration$
declare
  prefix text;
begin
  perform set_config('lock_timeout','3s',true);
  create schema budget_rehearsal;
  revoke all on schema budget_rehearsal from public, anon, authenticated, service_role;
  -- Preserve each authorization and its history. Expiry never frees a slot by itself.
  create function budget_rehearsal.revoke_only() returns trigger
    language plpgsql set search_path='' as $guard$
    begin
      if tg_op='UPDATE' and old.revoked_at is null and new.revoked_at is not null
        and (new.id,new.admin_id,new.approval_reference,new.valid_until)
          is not distinct from (old.id,old.admin_id,old.approval_reference,old.valid_until)
        then return new; end if;
      raise exception 'A budget permit can only be revoked once' using errcode='23514';
    end;
  $guard$;
  revoke all on function budget_rehearsal.revoke_only() from public, anon, authenticated, service_role;
  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace($ddl$
      create table budget_rehearsal.@permit (
        id uuid primary key default gen_random_uuid(),
        admin_id uuid not null,
        approval_reference text not null check (btrim(approval_reference)<>''),
        valid_until timestamptz not null check (isfinite(valid_until)),
        revoked_at timestamptz
      );
      create unique index @one_unrevoked_per_admin on budget_rehearsal.@permit(admin_id)
        where revoked_at is null;
      create trigger revoke_only before update or delete on budget_rehearsal.@permit
        for each row execute function budget_rehearsal.revoke_only();
      create table budget_rehearsal.@snapshot (
        permit_id uuid references budget_rehearsal.@permit,
        run integer check (run>0),
        available integer not null check (available between 0 and 1000000),
        requests integer[] not null check (
          cardinality(requests) between 2 and 10 and array_ndims(requests)=1
          and array_lower(requests,1)=1 and array_position(requests,null) is null
          and 0<=all(requests) and 1000000>=all(requests)),
        opened_at timestamptz not null default clock_timestamp(),
        actor uuid not null,
        primary key(permit_id,run)
      );
      create table budget_rehearsal.@receipt (
        permit_id uuid,
        run integer,
        slot integer check (slot between 1 and 10),
        outcome text not null check (outcome in ('reserved','manual_review','no_funding_required')),
        held integer not null check (held>=0 and (held>0)=(outcome='reserved')),
        actor uuid not null,
        recorded_at timestamptz not null default clock_timestamp(),
        primary key(permit_id,run,slot),
        foreign key(permit_id,run) references budget_rehearsal.@snapshot
      );
      create table budget_rehearsal.@review (
        permit_id uuid,
        run integer,
        held integer not null,
        manual integer not null,
        actor uuid not null,
        operator_kind text not null check (operator_kind='mac_mini_codex_for_admin'),
        reviewed_at timestamptz not null default clock_timestamp(),
        primary key(permit_id,run),
        foreign key(permit_id,run) references budget_rehearsal.@snapshot
      );
      alter table budget_rehearsal.@permit enable row level security;
      alter table budget_rehearsal.@snapshot enable row level security;
      alter table budget_rehearsal.@receipt enable row level security;
      alter table budget_rehearsal.@review enable row level security;
      revoke all on budget_rehearsal.@permit, budget_rehearsal.@snapshot,
        budget_rehearsal.@receipt, budget_rehearsal.@review from public, anon, authenticated, service_role;

      create function public.@budget_rehearsal(
        p_actor uuid, p_action text, p_permit uuid default null, p_run integer default null,
        p_available integer default null, p_requests integer[] default null, p_slot integer default null,
        p_held integer default null, p_manual integer default null, p_operator text default null
      ) returns jsonb language plpgsql security definer set search_path='' as $rpc$
      declare
        access_row budget_rehearsal.@permit;
        batch budget_rehearsal.@snapshot;
        checked budget_rehearsal.@review;
        current_run integer;
        requested integer;
        held_total bigint;
        manual_count integer;
        completed integer;
        items jsonb;
      begin
        -- Every transition, including rotation, takes the same lock. Statements
        -- after the wait must see the preceding commit, even for distinct slots.
        if current_setting('transaction_isolation') <> 'read committed' then return null; end if;
        select * into access_row from budget_rehearsal.@permit
          where admin_id=p_actor and revoked_at is null
            and (id=p_permit or (p_action='view' and p_permit is null))
          for update;
        if not found then return null; end if;
        perform 1 from public.@admin_users where user_id=p_actor and active for share;
        if not found or clock_timestamp()>=access_row.valid_until then return null; end if;
        select * into batch from budget_rehearsal.@snapshot
          where permit_id=access_row.id order by run desc limit 1;
        current_run := coalesce(batch.run,0);
        select * into checked from budget_rehearsal.@review
          where permit_id=access_row.id and run=current_run;
        select coalesce(sum(held),0),count(*) filter (where outcome='manual_review'),count(*)
          into held_total,manual_count,completed from budget_rehearsal.@receipt
          where permit_id=access_row.id and run=current_run;

        if p_action='view' then
          select jsonb_agg(jsonb_build_object('slot',n,'requested',batch.requests[n],
            'outcome',coalesce(r.outcome,'pending'),'held',coalesce(r.held,0)) order by n)
            into items from generate_subscripts(batch.requests,1) n
            left join budget_rehearsal.@receipt r on r.permit_id=access_row.id and r.run=current_run and r.slot=n;
          return jsonb_build_object('simulationOnly',true,'permit',access_row.id,'run',current_run,
            'available',batch.available,'rounds',coalesce(items,'[]'::jsonb),
            'reviewedAt',checked.reviewed_at);
        end if;
        if p_permit is distinct from access_row.id or p_run is distinct from current_run then return null; end if;
        if p_action='open' then
          if (batch.run is not null and checked.run is null)
            or p_available is null or p_requests is null
            or num_nonnulls(p_slot,p_held,p_manual,p_operator)<>0 then return null; end if;
          insert into budget_rehearsal.@snapshot(permit_id,run,available,requests,actor)
            values(p_permit,current_run+1,p_available,p_requests,p_actor);
          current_run := current_run+1;
        elsif p_action='reserve' and batch.run is not null then
          requested := batch.requests[p_slot];
          if requested is null or num_nonnulls(p_available,p_requests,p_held,p_manual,p_operator)<>0
            then return null; end if;
          -- Stable retry, including after review. No failed slot is automatically retried.
          if not exists (select from budget_rehearsal.@receipt
            where permit_id=p_permit and run=current_run and slot=p_slot) then
            if checked.run is not null then return null; end if;
            insert into budget_rehearsal.@receipt(permit_id,run,slot,outcome,held,actor)
              values(p_permit,current_run,p_slot,
                case when requested=0 then 'no_funding_required'
                     when requested>batch.available-held_total then 'manual_review' else 'reserved' end,
                case when requested>batch.available-held_total then 0 else requested end,p_actor);
          end if;
        elsif p_action='review' and batch.run is not null then
          if completed<>cardinality(batch.requests) or held_total>batch.available
            or p_held is distinct from held_total or p_manual is distinct from manual_count
            or p_operator is distinct from 'mac_mini_codex_for_admin'
            or num_nonnulls(p_available,p_requests,p_slot)<>0 then return null; end if;
          insert into budget_rehearsal.@review(permit_id,run,held,manual,actor,operator_kind)
            values(p_permit,current_run,p_held,p_manual,p_actor,p_operator)
            on conflict (permit_id,run) do nothing;
        else return null;
        end if;
        return jsonb_build_object('simulationOnly',true,'run',current_run,'action',p_action);
      end;
      $rpc$;
      revoke all on function public.@budget_rehearsal(uuid,text,uuid,integer,integer,integer[],integer,integer,integer,text)
        from public, anon, authenticated, service_role;
      grant execute on function public.@budget_rehearsal(uuid,text,uuid,integer,integer,integer[],integer,integer,integer,text)
        to service_role;
    $ddl$, '@', prefix);
  end loop;
end $migration$;
