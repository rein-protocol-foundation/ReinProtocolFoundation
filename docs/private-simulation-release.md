# Private simulation release

This schedule covers only the [budget simulation](budget-rehearsal.md) (#157) and
[reminder rehearsal](reminder-rehearsal.md) (#153). It creates no permits, users, tasks,
payments, votes, messages or publication changes. It requires no migration.

## Decision for each feature

1. The existing server settings are independent. If present, only the exact string
   `true` enables the corresponding feature under its existing rules. This explicit
   setting is independent of the schedule and will **not** expire with it. Any other
   value, including empty, whitespace or `false`, blocks the feature. Never remove
   an explicit denial to troubleshoot a closed window.
2. Only an absent setting can use its entry in the [server plan](../lib/admin/rehearsal-plan.ts).
   Removing one entry closes that fallback. An empty plan closes both. The initial entries
   run from **2026-12-30 22:00 PST** inclusive to **2026-12-31 22:00 PST** exclusive
   (2026-12-31 06:00 to 2027-01-01 06:00 UTC). Each requires canonical UTC timestamps
   with milliseconds, positive duration and a maximum of 24 hours. Builds, restarts and
   redeployments cannot move the deadline.
3. Independently review and merge through the Foundation website's main branch.
   The [server gate](../lib/admin/rehearsal-release.ts) checks the production build,
   [Vercel system metadata](https://vercel.com/docs/environment-variables/system-environment-variables),
   production target and runtime, deployment and project identifiers, the project name,
   team deployment hostname, Foundation production domain and site origin, and GitHub
   repository ID, owner, name, branch and commit. It rejects PR builds. The project
   is pinned by its team, name, domain and repository. The opaque deployment and project
   IDs are checked for presence and format. Data must resolve to prod, with the database
   setting either absent or exactly `prod`. No request headers, query parameters or
   external switch services participate. Missing required metadata closes the fallback.
4. The gate runs before authentication and again before the operation. Reads also check
   before returning data. An already dispatched write can finish after the deadline.
   The database independently checks active membership, scope, expiry and revocation
   under lock. Keep authorization deadlines within the approved test period. Existing
   version checks, simulated receipts, audit and publication protections still apply.

## Before issuing a permit

Refresh the canonical production Admin → Gather page while signed in as an existing active
Admin. Verify the intended release separately. The read-only notice shows each feature's
current availability. It needs no rehearsal permit and grants none. It never lists permits,
actors, deployment details or reasons for denial. A page already open can be stale.

- **Temporary window open** requires the expected UTC deadline and enough time for cleanup.
- **Explicitly enabled** indicates the original setting. Do not count this as schedule verification.
- **Unavailable**, an absent notice or a mismatched deadline means stop. Do not enroll a draft
  or change settings to force the test. Confirm the deployed revision and configuration first.

Only after this check and separate authorization may an operator issue a permit for the
specified person and test. Verify private access again. Keep independent evidence of the
delegated Admin check. A recorded declaration alone cannot establish independent review.

## Early stop and restoration

- For immediate withdrawal revoke the exact database permit through the authorized operator.
  Preserve records. Do not rely on deploying a change to invalidate old deployment URLs.
- For reminders, arrange the active original owner's explicit audited release **before**
  the application window closes. Revocation or expiry leaves the draft protected. The owner
  can still use the release-only control while the gate is open. If time runs out, keep the
  lock and obtain a separately reviewed release window for safe cleanup. Never publish,
  reopen registration or delete history as a workaround.
- Withdraw either plan entry through a reviewed PR or restore the prior no-plan version.
  Where authorized, an explicit denial takes precedence on deployments carrying it.
  Verify the status after a fresh login, check stale forms are refused and keep prior
  permits revoked. Never roll back to a still-active schedule unintentionally. Future
  windows require fresh review, absolute dates and separate authorization.

## 上线核对

在正式站点刷新后台「活动」。只有在职管理员能看到两项状态。请先确认对应项目显示「临时开放至」
及正确的 UTC 截止时间，再单独审批和登记。显式启用不随计划到期。不可用、状态缺失或
时间不符时停止，不要先登记提醒保护。提前结束时撤销对应许可，提醒原负责人须在窗口关闭前
明确解除保护并核对审计。错过时段则保留保护，另行审批清理窗口。回退代码不会撤销旧许可。
