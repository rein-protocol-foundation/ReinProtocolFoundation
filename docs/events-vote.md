# One private Events vote · 下一轮 Events 试点

[Decision C1 and Nori #601](https://github.com/rein-protocol-foundation/nori-agent/pull/601)
apply to one future round. The migration creates no round, date, caller, ballot, release or
schedule. The HTTP entry point stays disabled unless `FOUNDATION_EVENTS_VOTE_ENABLED` is exactly
`true`. No generic poll can enroll itself by using the name Events.

C1 仅适用于下一轮。迁移不写首轮日期，不开户、排期、开票或发布结果。入口默认关闭。
普通投票即使名为 Events 也不会被纳入试点。其他票种和在途轮次保留原有规则。

| Nori preflight | Foundation enforcement | 数据库边界 |
| --- | --- | --- |
| Cadence and intake | Operator enrollment requires a unique round ID, authorization reference, workspace, caller and a **new** vote type. Supply both the approved anchor and opening. Both must be Wednesday 10:00 in Los Angeles, separated by a nonnegative multiple of 14 calendar days. | 沿用原提案入口。按数据库时钟在开票前 24 小时停止收件和修改。#601 未裁定恰好压线的情况，保守拒收。专用票种禁止普通开轮。 |
| Electorate | After intake closes and strictly before opening, an operator inserts one snapshot with candidate IDs. The database derives distinct nondeleted contacts for active directors and stamps freeze time. | 名册与候选一同冻结。新增董事不补入。每次投票重验当前身份与董事权限，撤权后拒收。 |
| Candidates | Require 1 through min(10, frozen director count) distinct submitted proposals of this type. Freeze IDs, titles and versions. No implicit ranking or truncation. | 允许单候选。拒收空池、重复、跨票种、超额和截止后提交的候选。不得按静态票种上限推算实际名额。 |
| Ballot | Both the signed event and database acceptance must fall in [10:00, 10:45). Serialize on the round. One record per contact, one candidate or explicit abstention. | 每人等权。相同选择重试只返回相同回执。拒绝改票、反对、多选及过期请求。 |
| Outcome | Compute on demand after close. A single positive leader wins. Ties and all abstentions have no winner. | 计票不自动发布、不更改普通提案评选状态、不产生资金动作。 |
| Access | No individual ballot endpoint. Current directors can request totals after close. Other verified callers can obtain only the exact decision independently approved for release after close. | 选票与普通列表隔离。审批须有依据且绑定实际结果。撤销后拒绝查询。任何人都不能通过本接口取得逐人票据。 |

## Private adapter contract · 私信合约

`POST /api/agent/events-vote` requires the original Slack event callback body, signature and
request timestamp plus the usual caller ID and bearer credential. The registered caller must have
only `events.vote`, one exact Slack workspace and an explicit IM allowlist. The server checks the
Slack signature. The environment-scoped service RPC rechecks the credential, round, channel, link,
current role where required, and clock. Treat the server and database service credentials as trusted
infrastructure. Never distribute them to the forwarding adapter.

Only an original top-level human IM is eligible. The text grammar is `events <round-uuid> approve
<proposal-uuid>` or `events <round-uuid> <action>` with `abstain`, `candidates`, `summary` or
`result`. The route returns a private no-store projection. Both writes return only
`{"recorded":true}`. No API grants enrollment, freeze or release privileges. Failures carry no
body. Do not route through ordinary governance commands, message history, model input or logs.

接入方必须保留 Slack 私信原文及签名，在进入模型、日志和记忆前隔离，确认私信对端后仅向本人
返回响应。通用转发凭据不能代投。董事汇总仅含各候选票数、弃权数和结论，其他人获批后仅见结论。
本次未接入 Nori 私信转发或实际回执投递，未证明生产端到端保密。

## Release and verification · 发布与验收

1. Compare remote history and back up structure. Apply the additive `private_events_vote` migration
   first. Verify both prefixes, RLS, table revocations, service-only entry points and intake triggers.
2. Deploy the app with activation absent. An empty unauthenticated POST must return 403 with no body.
   To roll back, disable the route and restore the previous application, retaining the schema and
   protections. If ever enrolled, operator revocation is terminal. Never replay votes.
3. Run `npm test` and `npm run test:e2e:data`. The SQL test replaces the clock only inside a rolled-back
   disposable database. For concurrent verification use two connections to a fresh disposable database
   with the fixture up to the race boundary. Hold the first transaction open and verify the second blocks
   on a conflicting vote, a role revocation or a closing summary. Commit and verify respectively a
   refusal, a refusal and totals including the last ballot. Destroy the database afterwards.

本地合成验收覆盖跨夏令时、压线、单候选、人数与十项上限、权限、重试、并发、平票、全弃权、
结果审批撤销与普通流程兼容。发布后只核对结构、权限和未启用入口。实际首轮日期、开票授权、
私信接入与真实受众验收仍缺，不能据此认定已开票、已冻结或已通过真实验收。
