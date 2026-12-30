-- No enrollment, background job, provider or write to the live reminder pipeline.
-- The operator checks historical evidence independently before inserting a permit.
do $migration$
declare
  prefix text;
begin
  perform set_config('lock_timeout','3s',true);
  create schema reminder_rehearsal;
  revoke all on schema reminder_rehearsal from public, anon, authenticated, service_role;
  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace($ddl$
      -- One key arbitrates publication vs enrollment, even across stale snapshots.
      -- Remember past publication when an ordinary event returns to draft.
      create table reminder_rehearsal.@visibility (
        event_id uuid primary key,
        state text not null check (state in ('protected','ever_public','checking'))
      );
      create table reminder_rehearsal.@permit (
        event_id uuid primary key,
        session_id uuid not null,
        owner_id uuid not null,
        alternate_id uuid check (alternate_id <> owner_id),
        approval_reference text not null check (btrim(approval_reference)<>''),
        history_reference text not null check (btrim(history_reference)<>''),
        valid_until timestamptz not null check (isfinite(valid_until)),
        revoked_at timestamptz,
        lead_id uuid not null,
        phase text not null check (phase in ('ready','active','handoff','cancelled','released')),
        version integer not null check (version>0),
        starts_at timestamptz not null,
        zone text not null,
        delayed_slot int check (delayed_slot in (24,2)),
        delayed_start timestamptz,
        check ((delayed_slot is null)=(delayed_start is null))
      );
      create table reminder_rehearsal.@receipt (
        event_id uuid not null references reminder_rehearsal.@permit,
        version integer not null,
        starts_at timestamptz not null,
        hours integer not null check (hours in (24,2)),
        due_at timestamptz not null,
        simulated_at timestamptz not null,
        actor_id uuid not null,
        primary key(event_id,starts_at,hours),
        check (simulated_at < due_at and due_at < starts_at)
      );
      -- Keep even action names and actor associations out of the general audit feed.
      -- No schedule, slot, receipt payload or private reference belongs in this journal.
      create table reminder_rehearsal.@audit (
        event_id uuid not null,
        version integer not null,
        action text not null,
        actor_type text not null check (actor_type in ('operator','admin')),
        actor_id text not null,
        recorded_at timestamptz not null default clock_timestamp(),
        primary key(event_id,version)
      );
      alter table reminder_rehearsal.@audit enable row level security;
      alter table reminder_rehearsal.@visibility enable row level security;
      alter table reminder_rehearsal.@permit enable row level security;
      alter table reminder_rehearsal.@receipt enable row level security;
      revoke all on reminder_rehearsal.@audit, reminder_rehearsal.@visibility, reminder_rehearsal.@permit, reminder_rehearsal.@receipt
        from public,anon,authenticated,service_role;

      create function reminder_rehearsal.@guard() returns trigger language plpgsql security definer
        set search_path='' as $guard$
      begin
        if tg_op <> 'INSERT' then
          -- FOR UPDATE at enrollment does not change the event's row version.
          -- An older snapshot may miss the permit. Arbitrate on the same unique
          -- key even for DELETE, identity changes and reopening registration.
          -- Remove only our own transient probe. Ordinary drafts keep no marker.
          if old.publication_status='draft' and old.published_at is null and old.attendance_status='closed'
            and (tg_op='DELETE' or new.id<>old.id or new.publication_status<>'draft'
              or new.published_at is not null or new.attendance_status<>'closed') then
            insert into reminder_rehearsal.@visibility values(old.id,'checking') on conflict do nothing;
            if found then
              delete from reminder_rehearsal.@visibility where event_id=old.id and state='checking';
            elsif not exists (select from reminder_rehearsal.@visibility where event_id=old.id and state='ever_public') then
              raise exception 'protected draft' using errcode='23514';
            end if;
          end if;
          if old.publication_status='published' or old.published_at is not null then
            insert into reminder_rehearsal.@visibility values(old.id,'ever_public') on conflict do nothing;
          end if;
          if tg_op='DELETE' then return old; end if;
        end if;
        if new.publication_status='published' or new.published_at is not null then
          insert into reminder_rehearsal.@visibility values(new.id,'ever_public')
            on conflict(event_id) do update set state='ever_public'
              where reminder_rehearsal.@visibility.state='ever_public';
          if not found then raise exception 'protected draft' using errcode='23514'; end if;
        end if;
        return new;
      end $guard$;
      create trigger private_rehearsal_guard before insert or delete or update of
        id,publication_status,published_at,attendance_status on public.@events
        for each row execute function reminder_rehearsal.@guard();

      -- Private operator insert only. Freeze the session and authorized identities.
      create function reminder_rehearsal.@enroll() returns trigger language plpgsql
        set search_path='' as $enroll$
      begin
        select e.timezone,s.starts_at into strict new.zone,new.starts_at
          from public.@events e join public.@event_sessions s on s.event_id=e.id
          where e.id=new.event_id and s.id=new.session_id and e.publication_status='draft'
            and e.published_at is null and e.attendance_status='closed'
          for update of e for share of s;
        if new.revoked_at is not null or least(new.valid_until,new.starts_at)<=clock_timestamp()
          or not isfinite(new.starts_at) or not exists (select from pg_timezone_names where name=new.zone)
          or exists (select from public.@event_reminder_pilots where event_id=new.event_id)
          or not exists (select from public.@admin_users where user_id=new.owner_id and active for share)
          or (new.alternate_id is not null and not exists
            (select from public.@admin_users where user_id=new.alternate_id and active for share))
          or not exists (select from public.@admin_audit_log where entity_type='event' and entity_id=new.event_id
            and action='event.created' and actor_type='admin')
          or exists (select from public.@admin_audit_log where entity_type='event' and entity_id=new.event_id
            and action='event.publication_changed' and (details->>'status' is null or details->>'status'='published'))
          then raise exception 'ineligible rehearsal'; end if;
        insert into reminder_rehearsal.@visibility values(new.event_id,'protected');
        new.lead_id:=new.owner_id;
        new.phase:='ready';
        new.version:=1;
        new.delayed_slot:=null;
        new.delayed_start:=null;
        insert into reminder_rehearsal.@audit(event_id,version,action,actor_type,actor_id)
          values(new.event_id,1,'protected','operator',current_user);
        return new;
      end $enroll$;
      create trigger enroll before insert on reminder_rehearsal.@permit
        for each row execute function reminder_rehearsal.@enroll();

      -- The server derives p_actor from the authenticated admin session, never FormData.
      create function public.@reminder_rehearsal(p_event uuid,p_actor uuid,p_action text,
        p_version integer default null,p_start timestamptz default null,p_hours integer default null)
        returns jsonb language plpgsql security definer set search_path='' as $rpc$
      declare
        item reminder_rehearsal.@permit%rowtype;
        other uuid;
        stamp timestamptz;
        expired boolean;
        slot integer;
        due timestamptz;
        delayed timestamptz;
        plan jsonb:='[]';
        receipts jsonb;
        available boolean;
      begin
        if p_actor is null or p_action is null then return null; end if;
        select * into item from reminder_rehearsal.@permit where event_id=p_event
          and phase<>'released' and p_actor in (owner_id,alternate_id) for update;
        if not found then return null; end if;
        perform 1 from public.@admin_users where user_id=p_actor and active for share;
        if not found then return null; end if;
        other:=case when item.lead_id=item.owner_id then item.alternate_id else item.owner_id end;
        if p_actor<>item.lead_id and p_actor<>item.owner_id and item.phase<>'handoff' then return null; end if;
        if p_action='offer' and not exists (select from public.@admin_users where user_id=other and active for share)
          then return null; end if;
        stamp:=clock_timestamp();
        expired:=item.revoked_at is not null or stamp>=least(item.valid_until,item.starts_at);
        -- Revocation/expiry ends data access. The original active administrator
        -- retains only the explicit lock-release control, never the old plan.
        if expired then
          if p_actor<>item.owner_id then return null; end if;
          if p_action='view' then
            return jsonb_build_object('simulationOnly',true,'expired',true,'version',item.version);
          end if;
          if p_action<>'release' then return null; end if;
        end if;
        if p_action<>'view' and (p_version is distinct from item.version
          or (p_action='reschedule')<>(p_start is not null)
          or (p_action in ('simulate','delay'))<>(p_hours is not null)
          or (p_hours is not null and p_hours not in (2,24))) then return null; end if;

        -- Use the formal local quiet-hour calculation. Only preview still-future offsets.
        foreach slot in array array[24,2] loop
          due:=public.@reminder_allowed_at(item.starts_at-make_interval(hours=>slot),item.zone);
          delayed:=public.@reminder_allowed_at(due+interval '1 hour',item.zone);
          if item.delayed_start=item.starts_at and item.delayed_slot=slot then due:=delayed; end if;
          available:=item.phase='active' and not expired and p_actor=item.lead_id
            and stamp<item.starts_at-make_interval(hours=>slot) and due<least(item.starts_at,item.valid_until)
            and not exists (select from reminder_rehearsal.@receipt
              where event_id=p_event and starts_at=item.starts_at and hours=slot);
          if p_hours=slot and p_action in ('simulate','delay') then
            if not available then return null; end if;
            if p_action='delay' then
              if item.delayed_slot is not null or delayed>=least(item.starts_at,item.valid_until) then return null; end if;
              item.delayed_slot:=slot;
              item.delayed_start:=item.starts_at;
            else
              insert into reminder_rehearsal.@receipt values(p_event,item.version,item.starts_at,slot,due,stamp,p_actor);
            end if;
          end if;
          plan:=plan||jsonb_build_object('hours',slot,'due',due,'available',available,
            'canDelay',available and item.delayed_slot is null and delayed<least(item.starts_at,item.valid_until));
        end loop;

        if p_action='view' then
          select coalesce(jsonb_agg(jsonb_build_object('version',version,'hours',hours,'due',due_at,
            'simulatedAt',simulated_at,'simulationOnly',true) order by version desc),'[]') into receipts
            from reminder_rehearsal.@receipt where event_id=p_event;
          return jsonb_build_object('simulationOnly',true,'phase',item.phase,'version',item.version,
            'owner',p_actor=item.owner_id,'lead',p_actor=item.lead_id,'alternate',other is not null,
            'expired',expired,'until',item.valid_until,'start',item.starts_at,'zone',item.zone,
            'slots',plan,'receipts',receipts);
        elsif p_action='release' then
          if p_actor<>item.owner_id or (not expired and item.phase<>'cancelled') then return null; end if;
          delete from reminder_rehearsal.@visibility where event_id=p_event and state='protected';
          if not found then raise exception 'missing protection'; end if;
          item.phase:='released';
        elsif p_action='cancel' and p_actor in (item.owner_id,item.lead_id) and item.phase<>'cancelled' then
          item.phase:='cancelled';
        elsif p_action='accept' and item.phase='handoff' and p_actor=other then
          item.lead_id:=p_actor;
          item.phase:='active';
        elsif p_action='restore' and item.phase='cancelled' and p_actor=item.owner_id
          and item.starts_at>stamp then
          item.lead_id:=item.owner_id;
          item.phase:='active';
        elsif p_actor<>item.lead_id then return null;
        elsif p_action='start' and item.phase='ready' and item.starts_at>stamp then item.phase:='active';
        elsif item.phase<>'active' then return null;
        elsif p_action='reschedule' and isfinite(p_start) and p_start>stamp and p_start<>item.starts_at then
          item.starts_at:=p_start;
        elsif p_action='offer' and other is not null and item.starts_at>stamp then item.phase:='handoff';
        elsif p_action not in ('simulate','delay') then return null;
        end if;

        update reminder_rehearsal.@permit set version=item.version+1, starts_at=item.starts_at,
          lead_id=item.lead_id,phase=item.phase,delayed_slot=item.delayed_slot,delayed_start=item.delayed_start
          where event_id=p_event;
        insert into reminder_rehearsal.@audit(event_id,version,action,actor_type,actor_id)
          values(p_event,item.version+1,p_action,'admin',p_actor::text);
        return jsonb_build_object('simulationOnly',true,'version',item.version+1);
      end $rpc$;
      revoke all on function reminder_rehearsal.@guard(),reminder_rehearsal.@enroll(),
        public.@reminder_rehearsal(uuid,uuid,text,integer,timestamptz,integer)
        from public,anon,authenticated,service_role;
      grant execute on function public.@reminder_rehearsal(uuid,uuid,text,integer,timestamptz,integer)
        to service_role;
    $ddl$,'@',prefix);
  end loop;
end $migration$;
