# Private reminder rehearsal · 管理员私有提醒预演

This is a manual, admin-only projection of **future** reminders. It creates no jobs, live
registrations, provider credentials, delivery attempts, messages or financial records. A simulated
receipt records the proposed due time and the preview time. It is never a channel receipt or a
proposal approval. [Formal reminders](activity-reminders.md) still require an approved publication,
an accepted lead, an exact private space and independent delivery evidence.

## Authorization and use

1. Before protecting a draft, verify the [release status and cleanup deadline](private-simulation-release.md)
   in Admin → Gather. An absent `FOUNDATION_REMINDER_REHEARSAL_ENABLED` allows only a reviewed
   temporary release. Reserve time for the original owner to release protection. The migration enrolls nothing. Require
   independent authorization for each draft, operator enrollment and any rollout. Use a trusted
   operator session in the correct environment. Neither the website nor the agent can create permits.
2. Check the original creation audit, all publication history and any older external evidence.
   Refuse uncertain history. The database requires an administrative creation record and rejects
   known publication, existing live enrollment, open registration, missing evidence or a mismatched
   session. A private visibility marker remembers publication from migration onward, including
   publication followed by a return to draft. A blank published timestamp alone proves nothing.
3. Only after verification, the operator inserts one row in the environment's private
   `reminder_rehearsal.<prefix>permit` with event_id, session_id, owner_id, optional alternate_id,
   approval_reference, history_reference and finite valid_until. References point to independent
   evidence. Use existing active admin user IDs only. Supply an alternate only if separately
   authorized. No operator action grants a role. The insert locks the draft, copies the session
   start and zone, protects publication and records an audit entry in one transaction.
4. After separate enablement, the authorized owner opens Gather → Edit event and explicitly
   confirms the private simulation. The server obtains the actor from requireAdmin. The service-only
   RPC locks the permit and checks current admin access, actor, version and database time.
   A second appointment can accept only after an offer. While handoff is pending neither can record
   reminders. Each accepted change advances the version. Reload stale forms instead of retrying.
5. Preview the 24-hour or 2-hour offset manually before its original deadline. The existing
   local 21:00–09:00 quiet-hours function applies before and after the optional one-hour delay.
   A delay is available once per event, only on the matching schedule. An offset at or beyond the
   start or authorization deadline is unavailable. The same event, start and offset can produce
   only one simulation, including after handoff, restart or restoration. A different activity
   may use the same administrator. Changing the simulated start in UTC affects only the copy.
6. Cancellation leaves the lock intact. While the grant is still valid, only the original owner
   may explicitly authorize a fresh version. Reaching the simulated start, expiration or operator
   revocation ends access to the plan and receipts. After cancellation or expiry only the active
   original owner can explicitly release protection. Release is terminal and audited. It does not
   publish, reopen registration, change the session, reissue a task or authorize a future publication.
   If the owner is unavailable, keep the lock. Do not delete history or reset a permit.

## Privacy and concurrency

- Only the configured environment allowlist can provision an admin at sign-in. Other sessions
  update email and last-seen time only if the verified user ID still has an active row. A missing
  row or failed update denies access. The RPC checks active membership again under a row lock.
- Enrollment and every operation that can take a closed draft out of protection compete on the
  same private event key, including deletion and reopening registration. A stale repeatable-read
  snapshot can fail with SQLSTATE 40001. Reload the current state before acting again. Enrollment
  never touches the event's business fields. Unprotected drafts retain no temporary check marker.
- Enrollment, transitions and release write a private journal in the same transaction. It records
  event, version, action, actor and time only. Neither the general admin audit feed nor its details
  receive rehearsal records. Application roles cannot read the journal. Revoked or expired permits
  expose only the release control and version to the still-active original owner.

## Verification and rollback

- Run lint, typecheck, unit tests and the build. The browser data runner includes
  `supabase/tests/reminder_rehearsals.sql` in its disposable SQL suite.
- The optional race runner requires Node 24+, PostgreSQL 17 binaries (initdb and pg_ctl on PATH)
  and the pg client, which can be installed outside the checkout. Set NODE_PATH to that installation's
  node_modules and run `node scripts/check-reminder-rehearsal.mjs`. It creates a temporary Unix-socket
  database with TCP off, applies migrations, tests two clients, restarts that database, checks
  persisted results and removes the fixture. It does not connect to an existing cluster.
- Before any deployment, independently review the full head and CI. Verify history, backup and
  restore readiness. Apply only the approved additive migration before the application. Verify both
  prefixes, restricted grants, private tables, the publication guard and the disabled UI. No draft,
  historical data or production service configuration is changed by installation.
- To roll back, disable the feature and restore the prior application. Keep the publication guard,
  visibility history, permits, audit and receipts. Never drop the guard to resolve an operational
  problem. Release requires the authorized admin control in a reviewed application.

## 验收边界

每场草稿须单独核验从未公开的证据、指定场次、在职管理员、授权依据和有效期。记录不完整时
不得登记。受保护期间禁止发布、开放报名和删除，取消或过期不会解除保护。改期只修改模拟副本。
交接须有预先授权的另一名管理员确认。取消后恢复须原负责人在授权期内再次确认，旧版本失效。
模拟回执仅表示未来时间的人工预演，不证明真实投递、正式审批、发布或付款。上线、登记、启用、
解除保护和真实验收分别处理。回滚时先关闭入口并回退应用，保留数据库保护和审计记录。

只有环境白名单可开通管理员权限。其他管理员登录时仅更新仍在职的记录，预演操作再加锁核验。
登记与开放报名、删除、发布等操作共用私有唯一键。旧快照冲突后须刷新核实，不自动重试。
登记、变更和解除仅写入私有审计表，普通日志及详情不展示预演记录。撤销或到期后，
在职原负责人只能看到解除保护所需的信息。
