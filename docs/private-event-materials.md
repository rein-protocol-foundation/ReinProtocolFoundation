# Private Gather pilot materials

This change ships with **no assignments**. Gather's existing image field still writes to public storage, including for drafts. A new event image requires an explicit public-use checkbox. Existing images and the event publication controls stay in place. Never put a private attachment, permission note or feedback in the public event form.

## Access and review

- An authorized operator must verify the event lead and the named personal reviewer independently of administrator status. Record the event UUID, their two verified Auth user IDs and a non-sensitive authorization reference in the matching environment's `event_material_grants` table through a separately authorized database operation. No application account can create or edit a grant. Do not infer an assignment from an administrator login, organizer text or an email address. No identity or login is created here.
- With an existing signed-in session, open **Private event materials** from the Gather editor or use `/admin/event-materials/<event UUID>`. The page sits outside the dashboard layout. The link alone grants nothing. The server rechecks the session and the database checks the specific assignment on each request. A lead can submit a photo (JPEG or PNG, at most 1 MiB), an anonymous feedback excerpt or a venue record. The lead removes identifying information, records facts and permission, and confirms them for each submission. There is no automatic anonymization or independent fact verification.
- Only the assigned reviewer can request the payload. The list contains metadata only. Match the item ID to the review and audit trail. Explicit acceptance requires prior preview of that immutable item and the reviewer's own confirmation. Session attribution cannot establish who was physically present. Neither action publishes, settles, changes the budget or authorizes payment.
- Either assigned participant can revoke an item. Revocation blocks subsequent reads and acceptance at commit. An open foreground tab checks permission every five seconds, closes on denial or a three-second check timeout, and clears on page hide or visibility change. Browser throttling or an already authorized in-flight response may delay removal from the screen. The preview uses a server action and in-memory rendering under private no-store headers. No public or signed object link is issued. Previously seen bytes, screenshots and saved copies cannot be recalled.
- For corrections, revoke and submit a new item. To retire an assignment set its disabled timestamp via an authorized operator, then provision a new grant if appropriate. Old materials do not transfer. Do not reactivate the old grant. The audit table records submission, preview, acceptance, revocation and clearing without raw content. Preserve necessary audit metadata under organization policy.
- Acceptance starts a 720-hour window. Reads stop at the deadline. The next successful daily maintenance transaction nulls the payload, including facts, permission notes and evidence, and records clearing. This does not erase backups. Without acceptance the clock has not started, including for an item revoked before acceptance. Do not invent an acceptance date or purge those records without a retention decision.

## Release gate

1. Before release, compare hosted migration history, the existing retention wrapper and its permissions against the repository. Confirm the active cron entry actually calls `public.run_retention_maintenance()` and that its owner can run it. Direct calls to `prod_run_retention_maintenance()` alone **skip material cleanup**. Stop if wiring or the existing wrapper differs. Check only job metadata, never material rows.

   ```sql
   select count(*) filter (where trim(lower(command)) in
     ('select public.run_retention_maintenance();','select public.run_retention_maintenance()')) as wrapper_jobs,
     count(*) filter (where command ilike '%prod_run_retention_maintenance%') as direct_prod_jobs
   from cron.job where active and command ilike '%run_retention_maintenance%';
   ```

   A metadata check on 2026-12-26 PST found one active daily wrapper and zero direct production calls. Recheck at release. Job configuration is no proof of execution or clearing.
2. On a disposable local database run the migration chain and `supabase/tests/event_materials.sql` via `npm run test:e2e:data`. Run `npx vitest run tests/event-material*.test.* tests/admin-event-budget.test.tsx tests/community-catalog.test.ts`. Verify the migration covers both environments. Never run the rollback fixture against a hosted database.
3. Only after explicit release approval, apply `20261226094120_private_event_materials.sql` before deploying the application. Do not backfill public assets or grant either existing pilot automatically. Verify no direct API access to the three tables, no client execution of the RPC and a no-store page/action response. Confirm both environment cleanup calls remain wired alongside the existing maintenance functions.
4. After separate authorization, use synthetic material and the actual designated sessions to verify refusal, review, revocation, and later a successful maintenance run with a matching clear receipt. No release or live cleanup is asserted here. For rollback, disable affected grants and restore the previous app while retaining the restricted tables, audit and cleanup path.
