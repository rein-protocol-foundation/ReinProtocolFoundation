-- One opt-in Events round per environment. No enrollment, clock anchor or credentials
-- are installed here. Ordinary polls and ballots keep their existing storage and rules.
do $migration$
declare
  prefix text;
begin
  perform set_config('lock_timeout', '3s', true);
  create schema events_vote;
  revoke all on schema events_vote from public, anon, authenticated, service_role;
  grant usage on schema events_vote to service_role;

  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace($ddl$
      create table events_vote.@round (
        singleton boolean primary key default true check (singleton),
        id uuid not null unique,
        authorization_reference text not null check (btrim(authorization_reference) <> ''),
        workspace_id text not null check (workspace_id ~ '^T[A-Z0-9]+$'),
        caller_id text not null references public.@rein_service_callers(caller_id),
        vote_type text not null unique references public.@rein_vote_types(vote_type),
        anchor_at timestamptz not null,
        opens_at timestamptz not null,
        revoked_at timestamptz,
        check (isfinite(anchor_at) and isfinite(opens_at) and opens_at >= anchor_at),
        check (extract(isodow from anchor_at at time zone 'America/Los_Angeles') = 3
          and (anchor_at at time zone 'America/Los_Angeles')::time = time '10:00'
          and (opens_at at time zone 'America/Los_Angeles')::time = time '10:00'
          and ((opens_at at time zone 'America/Los_Angeles')::date
               - (anchor_at at time zone 'America/Los_Angeles')::date) % 14 = 0)
      );

      create table events_vote.@snapshot (
        round_id uuid primary key references events_vote.@round(id),
        frozen_at timestamptz not null,
        directors uuid[] not null check (cardinality(directors) > 0),
        candidates uuid[] not null,
        versions jsonb not null,
        check (cardinality(candidates) between 1 and least(10, cardinality(directors)))
      );

      create table events_vote.@ballot (
        round_id uuid not null references events_vote.@snapshot(round_id),
        voter uuid not null,
        choice uuid, -- SQL null is explicit abstention. There is no second approval slot.
        event_id text not null unique,
        cast_at timestamptz not null,
        primary key (round_id, voter)
      );

      create table events_vote.@release (
        round_id uuid primary key references events_vote.@snapshot(round_id),
        decision jsonb not null,
        approval_reference text not null check (btrim(approval_reference) <> ''),
        approved_at timestamptz not null,
        revoked_at timestamptz
      );

      alter table events_vote.@round enable row level security;
      alter table events_vote.@snapshot enable row level security;
      alter table events_vote.@ballot enable row level security;
      alter table events_vote.@release enable row level security;
      revoke all on events_vote.@round, events_vote.@snapshot, events_vote.@ballot, events_vote.@release
        from public, anon, authenticated, service_role;

      -- Replaced only inside rolled-back, isolated database tests. No caller time override.
      create function events_vote.@instant() returns timestamptz language sql volatile
        set search_path = '' as 'select clock_timestamp()';

      -- Reserving a NEW type in the enrollment transaction prevents accidental adoption
      -- of an existing type, including a round that has already started.
      create function events_vote.@enroll() returns trigger language plpgsql set search_path = '' as $enroll$
      begin
        if tg_op = 'UPDATE' then
          if old.revoked_at is not null or new.revoked_at is null
             or (to_jsonb(new) - 'revoked_at') <> (to_jsonb(old) - 'revoked_at') then
            raise exception 'only terminal revocation is allowed';
          end if;
          return new;
        end if;
        insert into public.@rein_vote_types(vote_type, max_candidates, max_approvals_per_voter)
          values (new.vote_type, 10, 1);
        if events_vote.@instant() >= new.opens_at - interval '24 hours' then
          raise exception 'intake already closed';
        end if;
        return new;
      end $enroll$;
      create trigger enroll before insert or update on events_vote.@round
        for each row execute function events_vote.@enroll();

      -- The dedicated type accepts ordinary author-confirmed proposals only during intake.
      -- Even an unscoped create_poll cannot put them in an ordinary, listable ballot set.
      create function events_vote.@guard_type() returns trigger language plpgsql security definer
        set search_path = '' as $guard$
      declare
        pilot events_vote.@round%rowtype;
      begin
        select * into pilot from events_vote.@round where vote_type = new.vote_type for share;
        if not found then return new; end if;
        if tg_table_name = '@rein_polls' then
          raise exception 'reserved vote type' using errcode = '23514';
        end if;
        -- Submitted text is otherwise editable without a new version. Do not
        -- let a late edit change what the operator freezes or what voters see.
        if tg_op = 'INSERT' then new.created_at := events_vote.@instant(); end if;
        if pilot.revoked_at is not null or events_vote.@instant() >= pilot.opens_at - interval '24 hours' then
          raise exception 'intake closed' using errcode = '23514';
        end if;
        return new;
      end $guard$;
      create trigger events_intake before insert or update on public.@rein_proposals
        for each row execute function events_vote.@guard_type();
      create trigger events_poll_boundary before insert on public.@rein_polls
        for each row execute function events_vote.@guard_type();

      -- Operator-only insert. Derive the complete electorate and candidate versions
      -- from canonical records. Neither a model nor the gateway supplies a voter count.
      create function events_vote.@freeze() returns trigger language plpgsql set search_path = '' as $freeze$
      declare
        pilot events_vote.@round%rowtype;
      begin
        if tg_op <> 'INSERT' then raise exception 'immutable snapshot'; end if;
        select * into strict pilot from events_vote.@round
          where id = new.round_id and revoked_at is null for update;
        if events_vote.@instant() < pilot.opens_at - interval '24 hours' then
          raise exception 'intake still open';
        end if;
        -- Acquire the candidate locks first. Read the electorate at the freeze
        -- point, never before a possible wait on a proposal update.
        select jsonb_object_agg(q.id, jsonb_build_object('title',q.title,'version',q.version))
          into new.versions from (
            select id,title,version from public.@rein_proposals
            where id = any(new.candidates) and status = 'submitted' and vote_type = pilot.vote_type
              and created_at < pilot.opens_at - interval '24 hours' order by id for share
          ) q;
        select array_agg(distinct c.id order by c.id) into new.directors
          from public.@people p left join public.@contributors k on k.id = p.contributor_id
          join public.@community_contacts c on (c.id = p.contact_id or c.id = k.contact_id)
          where p.person_type = 'director' and p.authorization_status = 'active' and c.deleted_at is null;
        if new.directors is null or array_ndims(new.candidates) is distinct from 1
           or cardinality(new.candidates) not between 1 and least(10,cardinality(new.directors)) then
          raise exception 'invalid electorate or candidate count';
        end if;
        if new.versions is null or (select count(*) from jsonb_object_keys(new.versions)) <> cardinality(new.candidates) then
          raise exception 'missing, duplicate or ineligible candidate';
        end if;
        new.frozen_at := events_vote.@instant();
        if new.frozen_at >= pilot.opens_at then raise exception 'too late to freeze'; end if;
        return new;
      end $freeze$;
      create trigger freeze_electorate before insert or update or delete on events_vote.@snapshot
        for each row execute function events_vote.@freeze();

      create function events_vote.@tally(p_round uuid) returns jsonb language sql stable set search_path = '' as $tally$
        with totals as (
          select candidate, count(b.choice) as votes
          from events_vote.@snapshot s cross join lateral unnest(s.candidates) candidate
          left join events_vote.@ballot b on b.round_id = s.round_id and b.choice = candidate
          where s.round_id = p_round group by candidate
        ), leaders as (
          select candidate from totals where votes > 0 and votes = (select max(votes) from totals)
        )
        select jsonb_build_object(
          'decision', case when (select count(*) from leaders) = 1
            then jsonb_build_object('outcome','winner','winner',(select candidate from leaders limit 1))
            else jsonb_build_object('outcome','no_winner','winner',null) end,
          'counts',(select jsonb_object_agg(candidate,votes) from totals),
          'abstentions',(select count(*) from events_vote.@ballot where round_id = p_round and choice is null))
      $tally$;

      -- Approval records are operator-only and bind the exact non-identifying projection.
      create function events_vote.@approve() returns trigger language plpgsql set search_path = '' as $approve$
      declare
        closes timestamptz;
      begin
        if tg_op = 'UPDATE' then
          if old.revoked_at is not null or new.revoked_at is null
             or (to_jsonb(new) - 'revoked_at') <> (to_jsonb(old) - 'revoked_at') then
            raise exception 'only terminal revocation is allowed';
          end if;
          return new;
        end if;
        select opens_at + interval '45 minutes' into strict closes from events_vote.@round
          where id = new.round_id and revoked_at is null for update;
        new.approved_at := events_vote.@instant();
        if new.approved_at < closes or new.decision is distinct from (events_vote.@tally(new.round_id)->'decision') then
          raise exception 'no matching closed result';
        end if;
        return new;
      end $approve$;
      create trigger approve before insert or update on events_vote.@release
        for each row execute function events_vote.@approve();

      -- Only the dedicated signed-IM adapter may invoke this. Serialize admission
      -- with closure and release, then sample the clock after waiting for authority.
      create function events_vote.@request(p_caller text, p_digest text, p_input jsonb)
      returns jsonb language plpgsql security definer set search_path = '' as $request$
      declare
        pilot events_vote.@round%rowtype;
        roster events_vote.@snapshot%rowtype;
        binding public.@rein_platform_links%rowtype;
        previous events_vote.@ballot%rowtype;
        action text := p_input->>'action';
        selected uuid := (p_input->>'candidate')::uuid;
        event_time timestamptz := to_timestamp((p_input->>'timestamp')::numeric);
        current_timepoint timestamptz;
        closes timestamptz;
        board boolean;
        approved jsonb;
      begin
        if action is null or action not in ('approve','abstain','candidates','summary','result')
          or (action = 'approve') <> (selected is not null)
          or (action <> 'approve' and p_input ? 'candidate')
          or jsonb_typeof(p_input) <> 'object'
          or p_input - array['roundId','workspaceId','userId','channelId','eventId','timestamp','action','candidate'] <> '{}'::jsonb
          or coalesce(p_input->>'channelId','') !~ '^D[A-Z0-9]+$'
          or coalesce(p_input->>'eventId','') !~ '^Ev[A-Z0-9]+$'
          or coalesce(p_input->>'timestamp','') !~ '^[1-9][0-9]{9}[.][0-9]{6}$'
          then return null; end if;

        select * into pilot from events_vote.@round
          where id = (p_input->>'roundId')::uuid and workspace_id = p_input->>'workspaceId'
            and caller_id = p_caller and revoked_at is null for update;
        if not found then return null; end if;
        select * into roster from events_vote.@snapshot where round_id = pilot.id;
        if not found then return null; end if;

        perform 1 from public.@rein_service_callers
          where caller_id = p_caller and credential_hash = p_digest and status = 'enabled' and revoked_at is null
            and scopes = array['events.vote']
            and platform_allowlist = jsonb_build_array(jsonb_build_object('platform','slack','workspace_id',pilot.workspace_id))
            and channel_allowlist ? (p_input->>'channelId') and not channel_allowlist ? '*' for share;
        if not found then return null; end if;
        select l.* into binding from public.@rein_platform_links l
          join public.@community_contacts c on c.id = l.contact_id
          where l.platform = 'slack' and l.platform_workspace_id = pilot.workspace_id
            and l.platform_user_id = p_input->>'userId' and l.status = 'verified'
            and l.revoked_at is null and c.deleted_at is null for share of l,c;
        if not found then return null; end if;
        perform 1 from public.@people p
          where p.person_type = 'director' and p.authorization_status = 'active'
          and (p.contact_id = binding.contact_id or p.contributor_id in (
            select k.id from public.@contributors k where k.contact_id = binding.contact_id for share
          )) for share;
        board := found;
        current_timepoint := events_vote.@instant();
        closes := pilot.opens_at + interval '45 minutes';
        if binding.validity_expires_at <= current_timepoint or binding.verified_at > event_time
          or event_time > current_timepoint or event_time < current_timepoint - interval '5 minutes'
          or event_time < pilot.opens_at then return null; end if;

        if action = 'result' then
          select decision into approved from events_vote.@release
            where round_id = pilot.id and revoked_at is null and approved_at <= event_time for share;
          if not found or approved is distinct from (events_vote.@tally(pilot.id)->'decision') then return null; end if;
          return jsonb_build_object('decision',approved);
        end if;
        if not board then return null; end if;
        if action = 'summary' then
          if event_time < closes then return null; end if;
          return events_vote.@tally(pilot.id);
        end if;
        if not binding.contact_id = any(roster.directors) or current_timepoint >= closes then return null; end if;
        if action = 'candidates' then
          return jsonb_build_object('candidates',roster.versions,'maxApprovalsPerVoter',1);
        end if;
        if selected is not null and not selected = any(roster.candidates) then return null; end if;

        select * into previous from events_vote.@ballot
          where round_id = pilot.id and voter = binding.contact_id;
        if found then
          if previous.choice is distinct from selected then return null; end if;
        else
          insert into events_vote.@ballot(round_id,voter,choice,event_id,cast_at)
            values (pilot.id,binding.contact_id,selected,p_input->>'eventId',current_timepoint)
            on conflict do nothing;
          if not found then return null; end if;
        end if;
        return jsonb_build_object('recorded',true);
      end $request$;

      create function public.@events_vote(p_caller text, p_digest text, p_input jsonb)
      returns jsonb language sql security invoker set search_path = '' as $entry$
        select events_vote.@request(p_caller,p_digest,p_input)
      $entry$;
      revoke all on function public.@events_vote(text,text,jsonb) from public, anon, authenticated;
      grant execute on function public.@events_vote(text,text,jsonb) to service_role;
    $ddl$, '@', prefix);
  end loop;
  revoke all on all functions in schema events_vote from public, anon, authenticated, service_role;
  grant execute on function events_vote.dev_request(text,text,jsonb),
    events_vote.prod_request(text,text,jsonb) to service_role;
end $migration$;
