# Private budget simulation · 私有预算模拟

Nori #157 · 2026-12-30 PST · Local engineering verification by Codex. Admin owns the
test check. The independent Mac mini Codex session has not performed that check yet.

## Boundary

The Gather dashboard uses the existing Admin session, scoped service client and admin form
dispatcher. If `FOUNDATION_BUDGET_REHEARSAL_ENABLED` is absent, only a reviewed
[temporary release](private-simulation-release.md) can open the feature. The migration creates
no permit, run, vote, proposal, role, scheduled work, payment or real financial record.
Turning on the flag alone grants no access. One environment-specific operator permit is
required for the existing active Admin. Both reads and writes recheck membership and expiry
under lock. Only the service role can invoke the scoped RPC. It accepts no external IDs for
events, proposals, funds, ballots or payments. Its only public-table dependency is admin_users.

The offline prototype's snapshot lock, one receipt per round, manual review on shortfall and
replay protection now use private simulation tables in both environments. All inputs are
synthetic. Never install the older offline migration or replay a historical approval. Do not
enter any real balance. This checks contention between already hypothetical requests.
It does not choose a Board winner, establish priority or approve expenditure.

The permit row serializes snapshots, receipts and checks at READ COMMITTED. Other isolation
levels fail closed. Each run freezes 2–10 integer requests and a starting balance in simulated
USD cents (0–1,000,000 each, an input bound only). A retry uses the original permit, run and
slot. It never grants another hold. Zero needs no funding. An overrun records zero and remains
marked for manual review. No notification is sent. All slots must have receipts and the reviewer
must independently enter the matching held total and manual count. Checking a shortfall records
the exception without funding it. Only a checked run permits a new independent simulation.
Prior snapshots, receipts and checks remain private. The dashboard shows the current run.

## Release and verification order

1. Independently review the full head and required CI. Compare remote migration history,
   verify backups and restore readiness, and check the existing reminder migration version
   20261231044452. Apply only the approved additive 20261231050645 migration before the app.
   No prior migration needs to run again. Check both prefixes, private ACLs and RLS, and verify
   that the panel stays hidden while disabled.
2. Verify the read-only Gather release status before enrollment. Only after separate rollout
   authorization, an operator verifies the existing active Admin
   user ID and correct prefix, and records a single scoped permit through a trusted DB session.
   Bind the values below. The example uses dev. No email, new role or direct service credential
   is needed by the reviewer. Do not edit an old permit to transfer history to another user.

   ```sql
   insert into budget_rehearsal.dev_permit(admin_id,approval_reference,valid_until)
   select user_id,$2,$3 from public.dev_admin_users
     where user_id=$1 and active and $3::timestamptz>clock_timestamp()
     returning id;
   ```

   Require one row, a nonempty authorization reference and a finite short expiry. If already
   enrolled, verify the existing permit and its scope before use. An expired permit must
   be explicitly revoked and replaced under fresh authorization. Explicit `true` has no
   scheduled cutoff. Revoke by setting revoked_at on the exact
   permit. Never reset history or reopen a revoked test.
3. In Admin → Gather → Private budget simulation, freeze a synthetic starting balance of
   1000 and requests `600, 600, 400`. Confirm the simulated rounds individually. Two contenders
   for the first 600 each should produce one hold and one manual review. The final 400 fits.
   After a timeout, reload and inspect the recorded slot before deciding whether to retry.
4. Hand the run number to the separately assigned Mac mini Codex context using the existing
   authorized Admin session. Reload Gather, verify the simulation label, run number, frozen
   values, every receipt, sum of holds and residual balance. For this example enter 1000 held
   and 1 manual. Confirm both simulation and operator declaration only after checking. Submit
   once and independently reload to verify the declaration timestamp and unchanged receipts.
   A mismatch means stop and report it. The timestamp only shows that the Admin session
   submitted matching totals and a declaration. Only the coordinator may record completion
   of the delegated review after verifying separate evidence of the reviewer and actions
   outside the website. No real financial sign-off is authorized.
5. Revoke the exact permit after testing and withdraw the release. Verify access denial and history
   preservation. Each Admin can have only one unrevoked permit per environment. Explicitly
   revoke even an expired permit before issuing another. Revocation is permanent. For another
   authorized test, repeat step 2 with fresh approval and a new permit ID. The new permit
   starts at run zero and cannot access or replay the previous permit's runs or receipts.
   Roll back by leaving the feature disabled and restoring the prior app.
   Keep the private records. No operational ledger repair or historical replay is needed.

## Local verification

Run `npm ci`, `npx next typegen`, `npm run typecheck`, `npm run lint`, `npm test` and
`npm run build`. The disposable SQL regression is included in `npm run test:e2e:data`.
With PostgreSQL 17 (pgcrypto, without pg_cron), initdb and pg_ctl on PATH, and pg 8.23.1
on NODE_PATH, run `node scripts/check-budget-rehearsal.mjs` and
`node scripts/check-reminder-rehearsal.mjs`. Each uses a fresh Unix-socket cluster with TCP
disabled. The budget test verifies lock waits, rollback, duplicate holds and checks, restart,
expiry, concurrent permit issuance, revocation, reauthorization, isolation of old runs and
unchanged official tables with a synthetic pre-existing balance.

Local results on the merged #76 baseline: Node 26.13.1, PostgreSQL 17.12. After generating
Next types, typecheck, lint, 671 unit tests, build and both database runners passed. Full browser/data CI,
deployed verification and the independent Admin check remain pending.

## 管理员操作与交接

先在后台核对模拟时段。经独立审核与上线授权后，操作员只登记现有在职 Admin 的限时测试许可。
在后台「活动」的「私有预算模拟」冻结 1000 美分和三轮申请 600、600、400，逐轮确认。
两笔 600 中一笔转人工，第三笔预留 400。不要输入真实资金、正式活动或投票数据。
独立 Mac mini Codex 代 Admin 重新打开页面，核对组号、逐笔金额、预留合计 1000、剩余 0、
人工复核 1 笔，再填写合计和笔数、确认身份声明并提交。刷新回读时间和原回执，记录实际操作。
时间戳只说明 Admin 会话已提交匹配的数字和声明。只有调度另行核实独立审核者及其操作证据后，
才能记录代 Admin 审核完成。核对不会补足余额或授权支付。
记录声明后才能在当前许可下新开一组。测试后停用开关、撤销本次许可并复核，保留全部历史。
每个环境中每位 Admin 最多有一份未撤销的许可。过期后仍须显式撤销，已撤销的许可不能恢复。
再次测试须重新授权并签发新许可，从第零组开始，无法读取或重放旧许可的记录。仅本地验证，尚未上线。
