-- C2 enrollment is independent of C1. No window, assignment or caller is provisioned here.
do $migration$
declare
  prefix text;
begin
  perform set_config('lock_timeout','3s',true);
  foreach prefix in array array['dev_', 'prod_'] loop
    execute replace($ddl$
      create table events_vote.@review_policy (
        round_id uuid primary key references events_vote.@round(id),
        caller_id text not null references public.@rein_service_callers(caller_id),
        channel_id text not null check (channel_id ~ '^[CDG][A-Z0-9]+$'),
        opens_at timestamptz not null,
        closes_at timestamptz not null check (closes_at > opens_at),
        authorization_reference text not null check (btrim(authorization_reference) <> ''),
        revoked_at timestamptz
      );
      create table events_vote.@review_assignment (
        id uuid primary key default gen_random_uuid(),
        round_id uuid not null references events_vote.@review_policy,
        route text not null check (route in ('fast_review','owner_review','proxy_review')),
        link_id uuid not null,
        reviewer_id uuid not null,
        verified_at timestamptz not null,
        dm_id text not null check (dm_id ~ '^D[A-Z0-9]+$'),
        valid_from timestamptz not null,
        valid_until timestamptz not null check (valid_until > valid_from and isfinite(valid_until)),
        authorization_reference text not null check (btrim(authorization_reference) <> ''),
        revoked_at timestamptz
      );
      create unique index on events_vote.@review_assignment(round_id,route) where revoked_at is null;

      -- Serialize configuration and admission against the same round as #74.
      create function events_vote.@review_enroll() returns trigger language plpgsql set search_path = '' as $fn$
      declare
        r events_vote.@round%rowtype;
      begin
        if tg_op = 'DELETE' then raise exception 'retain authorization history'; end if;
        select * into strict r from events_vote.@round where id=new.round_id for update;
        if tg_op = 'UPDATE' then
          if old.revoked_at is not null or new.revoked_at is null
            or (to_jsonb(new)-'revoked_at') <> (to_jsonb(old)-'revoked_at') then
            raise exception 'only terminal revocation is allowed';
          end if;
          new.revoked_at := events_vote.@instant();
        elsif tg_table_name = '@review_policy' then
          if r.revoked_at is not null or new.opens_at <= events_vote.@instant()
            or new.closes_at > r.opens_at - interval '24 hours'
            or exists (select from public.@rein_proposals where vote_type=r.vote_type) then
            raise exception 'requires a fresh authorized window';
          end if;
        elsif not exists (select from events_vote.@review_policy p where p.round_id=r.id
          and p.revoked_at is null and r.revoked_at is null and p.closes_at > events_vote.@instant()
          and new.valid_from >= p.opens_at and new.valid_until <= p.closes_at) then
          raise exception 'outside authorized window';
        else
          -- A platform tuple can be reverified in place. An appointment must not
          -- follow that tuple to a new contact or a new verification epoch.
          select l.contact_id,l.verified_at into strict new.reviewer_id,new.verified_at
            from public.@rein_platform_links l join public.@community_contacts k on k.id=l.contact_id
            where l.id=new.link_id and l.platform='slack' and l.platform_workspace_id=r.workspace_id
              and l.status='verified' and l.revoked_at is null and k.deleted_at is null
              and l.verified_at<=events_vote.@instant() and l.validity_expires_at>events_vote.@instant()
            for share of l,k;
        end if;
        return new;
      end $fn$;
      create trigger review_enroll before insert or update or delete on events_vote.@review_policy
        for each row execute function events_vote.@review_enroll();
      create trigger review_assign before insert or update or delete on events_vote.@review_assignment
        for each row execute function events_vote.@review_enroll();

      create table events_vote.@review_confirmation (
        id uuid primary key default gen_random_uuid(),
        round_id uuid not null references events_vote.@review_policy,
        proposal_id uuid not null,
        contact_id uuid not null,
        link_id uuid not null,
        route text not null,
        assignment_id uuid references events_vote.@review_assignment,
        document_digest bytea not null,
        event_id text not null unique,
        prepared_at timestamptz not null,
        expires_at timestamptz not null check (expires_at > prepared_at),
        starts_at timestamptz not null,
        check ((route='board_review') = (assignment_id is null))
      );
      create table events_vote.@review_receipt (
        id uuid primary key default gen_random_uuid(),
        confirmation_id uuid not null unique references events_vote.@review_confirmation,
        proposal_id uuid not null unique references public.@rein_proposals(id) deferrable initially deferred,
        version integer not null check (version=1),
        event_id text not null unique,
        received_at timestamptz not null
      );
      create table events_vote.@review_decision (
        receipt_id uuid primary key references events_vote.@review_receipt,
        outcome text not null check (outcome in ('approved','rejected')),
        event_id text not null unique,
        payload_digest text not null,
        decided_at timestamptz not null
      );
      alter table events_vote.@review_policy enable row level security;
      alter table events_vote.@review_assignment enable row level security;
      alter table events_vote.@review_confirmation enable row level security;
      alter table events_vote.@review_receipt enable row level security;
      alter table events_vote.@review_decision enable row level security;
      revoke all on events_vote.@review_policy, events_vote.@review_assignment,
        events_vote.@review_confirmation, events_vote.@review_receipt, events_vote.@review_decision
        from public, anon, authenticated, service_role;

      -- Only a confirmed guarded insert can enter this window. No silent edit of version one.
      create function events_vote.@review_guard() returns trigger language plpgsql security definer
        set search_path = '' as $fn$
      begin
        if not exists (select from events_vote.@round r join events_vote.@review_policy p on p.round_id=r.id
          where r.vote_type=new.vote_type) then return new; end if;
        if tg_op='INSERT' then
          if exists (select from events_vote.@review_receipt where proposal_id=new.id) then return new; end if;
        elsif new.status='withdrawn' and old.status='submitted' and
          (to_jsonb(new)-'status'-'updated_at')=(to_jsonb(old)-'status'-'updated_at') then return new;
        end if;
        raise exception 'confirmed receipt required' using errcode='23514';
      end $fn$;
      create trigger events_review_guard before insert or update on public.@rein_proposals
        for each row execute function events_vote.@review_guard();

      create function events_vote.@review_candidates() returns trigger language plpgsql set search_path = '' as $fn$
      begin
        if exists (select from events_vote.@review_policy where round_id=new.round_id) and
          (select count(*) from events_vote.@review_receipt x
           join events_vote.@review_confirmation c on c.id=x.confirmation_id
           join events_vote.@review_policy p on p.round_id=c.round_id
           where p.round_id=new.round_id and p.revoked_at is null and c.route='board_review'
             and x.proposal_id=any(new.candidates) and x.version=(new.versions->x.proposal_id::text->>'version')::int)
          <> cardinality(new.candidates) then raise exception 'unconfirmed board candidates'; end if;
        return new;
      end $fn$;
      create trigger review_candidates after insert on events_vote.@snapshot
        for each row execute function events_vote.@review_candidates();

      -- Explicit appointment only. A missing fast reviewer cannot become an exception,
      -- and a proxy cannot override an available owner. Never choose the author.
      create function events_vote.@review_coverage(rid uuid, fast boolean, author uuid)
        returns events_vote.@review_assignment language plpgsql set search_path = '' as $fn$
      declare
        a events_vote.@review_assignment%rowtype;
      begin
        select x.* into a from events_vote.@review_assignment x
          join events_vote.@round r on r.id=x.round_id
          join public.@rein_platform_links l on l.id=x.link_id
          join public.@community_contacts c on c.id=l.contact_id
          where x.round_id=rid and x.revoked_at is null and (x.route='fast_review')=fast
            and l.platform='slack' and l.platform_workspace_id=r.workspace_id
            and l.status='verified' and l.revoked_at is null and c.deleted_at is null
            and l.contact_id=x.reviewer_id and l.verified_at=x.verified_at
            and events_vote.@instant() >= greatest(l.verified_at,x.valid_from)
            and events_vote.@instant() < least(l.validity_expires_at,x.valid_until)
          order by x.route='proxy_review' limit 1 for share of x,l,c;
        if a.reviewer_id=author or a.valid_until<=events_vote.@instant() or
          not exists (select from public.@rein_platform_links where id=a.link_id
            and validity_expires_at>events_vote.@instant()) then return null; end if;
        return a;
      end $fn$;

      -- Operator-only evidence import, with a bound parameter (never log or store the raw callback).
      -- A relay assertion, caller-provided approval or unsigned transcript is insufficient.
      create function events_vote.@record_review(raw_body text) returns boolean
        language plpgsql set search_path = '' as $fn$
      declare
        body jsonb := raw_body::jsonb;
        msg jsonb := body->'event';
        parts text[] := regexp_match(msg->>'text','^review ([0-9a-f-]{36}) v1 (approved|rejected)$');
        r events_vote.@round%rowtype;
        p events_vote.@review_policy%rowtype;
        a events_vote.@review_assignment%rowtype;
        c events_vote.@review_confirmation%rowtype;
        x events_vote.@review_receipt%rowtype;
        proof public.@rein_ingress_assertions%rowtype;
        stamp timestamptz;
      begin
        if parts is null or body->>'type' is distinct from 'event_callback'
          or msg->>'type' is distinct from 'message' or msg->>'channel_type' is distinct from 'im'
          or msg ?| array['subtype','bot_id','edited','hidden','thread_ts'] then return false; end if;
        select * into r from events_vote.@round where workspace_id=body->>'team_id' and revoked_at is null for update;
        select * into p from events_vote.@review_policy where round_id=r.id and revoked_at is null;
        if not found then return false; end if;
        select * into x from events_vote.@review_receipt where id=parts[1]::uuid;
        select * into c from events_vote.@review_confirmation where id=x.confirmation_id and round_id=r.id;
        if not found or c.route='board_review' then return false; end if;
        perform 1 from public.@rein_proposals where id=x.proposal_id and status='submitted' and version=x.version for share;
        if not found then return false; end if;
        select i.* into proof from public.@rein_ingress_assertions i
          join public.@rein_service_callers s on s.caller_id=i.caller_id
          where i.platform='slack' and i.platform_workspace_id=r.workspace_id and i.source='http_signature'
            and i.platform_channel_id=msg->>'channel' and i.platform_user_id=msg->>'user'
            and i.event_id=body->>'event_id' and i.consumed_at is null
            and i.payload_digest=encode(sha256(convert_to(raw_body,'UTF8')),'hex')
            and i.event_at > x.received_at and s.status='enabled' and s.revoked_at is null
            and 'ingress.relay'=any(s.scopes) and (s.channel_allowlist ? i.platform_channel_id or s.channel_allowlist ? '*')
            and exists (select from jsonb_array_elements(s.platform_allowlist) e
              where e->>'platform'='slack' and e->>'workspace_id' in (r.workspace_id,'*')) for share of i,s;
        if not found then return false; end if;
        a := events_vote.@review_coverage(r.id,c.route='fast_review',c.contact_id);
        if a.id is distinct from c.assignment_id or a.dm_id<>proof.platform_channel_id then return false; end if;
        stamp := events_vote.@instant();
        if proof.event_at not between a.valid_from and stamp or
          stamp >= least(proof.expires_at,proof.event_at+interval '5 minutes',p.closes_at,a.valid_until,c.starts_at)
          or not exists (select from public.@rein_platform_links where id=a.link_id
            and platform_user_id=proof.platform_user_id and verified_at<=proof.event_at and validity_expires_at>stamp)
          then return false; end if;
        insert into events_vote.@review_decision values(x.id,parts[2],proof.event_id,proof.payload_digest,stamp)
          on conflict do nothing;
        return exists (select from events_vote.@review_decision where receipt_id=x.id
          and payload_digest=proof.payload_digest and outcome=parts[2]);
      end $fn$;

      create function events_vote.@review_request(p_caller text,p_digest text,p_assertion text,p_action text,p_input jsonb)
        returns jsonb language plpgsql security definer set search_path = '' as $fn$
      declare
        r events_vote.@round%rowtype;
        p events_vote.@review_policy%rowtype;
        a events_vote.@review_assignment%rowtype;
        c events_vote.@review_confirmation%rowtype;
        x events_vote.@review_receipt%rowtype;
        proof public.@rein_ingress_assertions%rowtype;
        author public.@rein_platform_links%rowtype;
        q public.@rein_proposals%rowtype;
        pid uuid := (p_input->>'id')::uuid;
        facts jsonb := p_input->'eventMaterials';
        amount integer := (p_input->>'requestedMinor')::integer;
        fingerprint bytea := sha256(convert_to((p_input-'confirmationId')::text,'UTF8'));
        stamp timestamptz;
        destination text;
        result text;
        decision jsonb;
        reply jsonb;
        fast boolean;
      begin
        if pid is null or p_action is null or p_action not in ('prepare','submit','status') then return null; end if;
        select * into r from events_vote.@round where revoked_at is null for update;
        select * into p from events_vote.@review_policy where round_id=r.id and caller_id=p_caller and revoked_at is null;
        if not found then return null; end if;
        perform 1 from public.@rein_service_callers s where s.caller_id=p_caller
          and s.credential_hash=p_digest and s.status='enabled' and s.revoked_at is null
          and (case when p_action='status' then 'governance.read' else 'governance.propose' end)=any(s.scopes)
          and (s.channel_allowlist ? p.channel_id or s.channel_allowlist ? '*')
          and exists (select from jsonb_array_elements(s.platform_allowlist) e
            where e->>'platform'='slack' and e->>'workspace_id' in (r.workspace_id,'*')) for update;
        if not found then return null; end if;
        select * into proof from public.@rein_ingress_assertions where assertion_token_hash=p_assertion
          and caller_id=p_caller and platform='slack' and platform_workspace_id=r.workspace_id
          and platform_channel_id=p.channel_id and consumed_at is null and event_at>=p.opens_at for share;
        if not found then return null; end if;
        select l.* into author from public.@rein_platform_links l
          join public.@community_contacts k on k.id=l.contact_id
          join public.@contributors t on t.contact_id=l.contact_id
          where l.platform='slack' and l.platform_workspace_id=r.workspace_id
            and l.platform_user_id=proof.platform_user_id and l.status='verified' and l.revoked_at is null
            and l.verified_at<=proof.event_at and k.deleted_at is null and t.status='active'
          for update of l for share of k,t;
        if not found then return null; end if;
        select * into x from events_vote.@review_receipt where proposal_id=pid;
        if x.id is not null then
          select * into c from events_vote.@review_confirmation where id=x.confirmation_id
            and round_id=r.id and contact_id=author.contact_id and link_id=author.id;
          if not found or p_action='prepare' or (p_action='submit' and
            (c.id is distinct from (p_input->>'confirmationId')::uuid or c.document_digest<>fingerprint))
            then return null; end if;
          select * into strict q from public.@rein_proposals where id=pid for share;
          if c.route<>'board_review' then
            a := events_vote.@review_coverage(r.id,c.route='fast_review',author.contact_id);
          end if;
        elsif p_action='status' then return null;
        else
          if (r.vote_type,p.opens_at,p.closes_at) is distinct from
            (p_input->>'voteType',(p_input->>'opensAt')::timestamptz,(p_input->>'closesAt')::timestamptz)
            or amount is null or amount<0 or facts is null or (facts->>'startAt') is null
            or (p_input->>'summary')::jsonb->'event' is distinct from facts
            or (p_input->>'summary')::jsonb->>'reviewOnly' is distinct from p_input->>'reviewRoute'
            or (facts->>'expectedAttendance')::int > (facts->>'capacity')::int then return null; end if;
          if amount>0 then
            if not (facts ?& array['budgetItems','estimateBasis']) then return null; end if;
            destination := 'board_review';
          else
            if not jsonb_contains(facts,'{"noHiddenCosts":true,"contractualCommitments":false,"reimbursementExpected":false}')
              then return null; end if;
            fast := jsonb_contains(facts,'{"routineExchange":true,"participantFeeMinor":0,"format":"online",
              "sensitiveRisk":false,"externalEndorsement":false,"otherExceptions":false}')
              and (facts->>'capacity')::int<=20;
            a := events_vote.@review_coverage(r.id,fast,author.contact_id);
            destination := a.route;
          end if;
        end if;

        stamp := events_vote.@instant();
        if proof.event_at>stamp or stamp>=least(proof.expires_at,proof.event_at+interval '5 minutes',
          author.validity_expires_at) then return null; end if;
        reply := jsonb_build_object('ok',true,'proposalId',pid,'roundId',r.id,'version',1,'authorizesSpending',false);
        if x.id is null then
          if stamp>=p.closes_at then return jsonb_build_object('ok',false,'reason','board_recheck_required'); end if;
          if stamp>=(facts->>'startAt')::timestamptz then return null; end if;
          if destination is null or stamp>=a.valid_until then
            return jsonb_build_object('ok',false,'reason','review_paused');
          end if;
          if destination is distinct from p_input->>'reviewRoute' or exists
            (select from events_vote.@review_receipt where event_id=proof.event_id) or exists
            (select from events_vote.@review_confirmation where event_id=proof.event_id) then return null; end if;
          if p_action='prepare' then
            insert into events_vote.@review_confirmation(round_id,proposal_id,contact_id,link_id,route,
              assignment_id,document_digest,event_id,prepared_at,expires_at,starts_at)
            values(r.id,pid,author.contact_id,author.id,destination,a.id,fingerprint,proof.event_id,stamp,
              least(stamp+interval '15 minutes',p.closes_at,a.valid_until,(facts->>'startAt')::timestamptz),
              (facts->>'startAt')::timestamptz) returning * into c;
            return reply || jsonb_build_object('status','prepared','approved',false,'reviewRoute',destination,
              'confirmationId',c.id,'expiresAt',to_char(c.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
          end if;
          select * into c from events_vote.@review_confirmation where id=(p_input->>'confirmationId')::uuid
            and proposal_id=pid and contact_id=author.contact_id and link_id=author.id
            and round_id=r.id and document_digest=fingerprint and route=destination
            and assignment_id is not distinct from a.id and expires_at>stamp and proof.event_at>prepared_at
            and author.verified_at<=prepared_at;
          if not found then return null; end if;
          insert into events_vote.@review_receipt(confirmation_id,proposal_id,version,event_id,received_at)
            values(c.id,pid,1,proof.event_id,stamp) returning * into x;
          if (public.@rein_guarded_write('submit_proposal',p_assertion,p_caller,author.contact_id,
            jsonb_build_object('id',pid,'proposer_contact_id',author.contact_id,'vote_type',r.vote_type,
              'title',p_input->>'title','summary',p_input->>'summary','requested_minor',amount,
              'currency',p_input->>'currency'))->>'ok') is distinct from 'true'
            or events_vote.@instant()>=least(c.expires_at,proof.expires_at,proof.event_at+interval '5 minutes',
              author.validity_expires_at)
            or (c.assignment_id is not null and not exists (select from public.@rein_platform_links
              where id=a.link_id and validity_expires_at>events_vote.@instant())) then
            raise exception 'submission refused';
          end if;
          result := 'pending';
        elsif q.status='withdrawn' then result := 'withdrawn';
        elsif q.version<>x.version or q.status<>'submitted' then result := 'paused';
        elsif c.route='board_review' then
          select rel.decision into decision from events_vote.@release rel
            join events_vote.@snapshot s on s.round_id=rel.round_id
            where rel.round_id=r.id and rel.revoked_at is null and pid=any(s.candidates)
              and (s.versions->pid::text->>'version')::int=x.version for share of rel;
          if decision is not null and decision=events_vote.@tally(r.id)->'decision' then
            result := case when decision->>'outcome'='no_winner' then 'no_winner'
              when decision->>'winner'=pid::text then 'selected' else 'not_selected' end;
          else result := 'pending'; end if;
        else
          select outcome into result from events_vote.@review_decision where receipt_id=x.id;
          if not found then
            result := case when stamp>=p.closes_at then 'board_recheck_required'
              when a.id is distinct from c.assignment_id or stamp>=least(a.valid_until,c.starts_at) then 'paused'
              else 'pending' end;
          end if;
        end if;
        if events_vote.@instant()>=least(proof.expires_at,proof.event_at+interval '5 minutes',
          author.validity_expires_at) then raise exception 'expired proof'; end if;
        return reply || jsonb_build_object('status',result,'approved',result='approved',
          'reviewRoute',c.route,'receiptId',x.id);
      end $fn$;

      create function public.@events_review(p_caller text,p_digest text,p_assertion text,p_action text,p_input jsonb)
        returns jsonb language sql security invoker set search_path = '' as $fn$
          select events_vote.@review_request(p_caller,p_digest,p_assertion,p_action,p_input)
        $fn$;
      revoke all on function events_vote.@review_enroll(), events_vote.@review_guard(),
        events_vote.@review_candidates(), events_vote.@review_coverage(uuid,boolean,uuid),
        events_vote.@record_review(text), events_vote.@review_request(text,text,text,text,jsonb),
        public.@events_review(text,text,text,text,jsonb) from public,anon,authenticated,service_role;
      grant execute on function events_vote.@review_request(text,text,text,text,jsonb),
        public.@events_review(text,text,text,text,jsonb) to service_role;
    $ddl$,'@',prefix);
  end loop;
end $migration$;
