# Events review receipts · 下一轮活动审核回执

C2 is a separate opt-in on the [C1 round](events-vote.md). No role, caller, assignment,
window, proposal, vote, message, reminder or funding action is created on installation.
Leave FOUNDATION_EVENTS_REVIEW_ENABLED unset. Enabling HTTP alone cannot enroll a round.

## Trust and handoff · 交接边界

- An operator must verify a fresh C1 round, a dedicated vote type, a separate C2 authorization
  reference, one registered caller and one exact Slack channel in that workspace. Bind these to
  review_policy before intake starts and before any proposals. Close at or before the C1 cutoff.
  Revocation is terminal. No ordinary proposal insert or silent edit of a C2 submission is accepted.
- Private review_assignment records require an independently verified appointment, reviewer
  link, direct channel and validity interval inside intake. Do not derive appointments from a
  proposal, event draft, role label, default administrator or policy consent. Owner first for
  exceptions, explicitly appointed proxy only during absence. Missing coverage or a self-review
  cannot authorize a decision. Reverification invalidates the old appointment.
- POST /api/agent/events-review uses the existing caller and bearer headers, JSON
  `{action,proof:{assertion},input}` and private, no-store responses. The trusted adapter must
  bind the current Slack event, workspace, channel, author, document and route to its confirmation
  state. It must show every fact, require a later explicit confirmation, and keep assertion and
  confirmation values out of model input. A relay assertion proves the sender, not the intent.
- prepare (governance.propose) takes id, voteType, title, summary, requestedMinor, currency,
  eventMaterials, reviewRoute, opensAt and closesAt. The summary must be the exact #599 JSON
  document. Recompute the route from the independent facts. Positive amounts always go to the
  Board. Only routine online exchanges with at most 20 people, zero cost, no fees, reimbursement,
  commitments, sensitive risk, endorsement or other exceptions can reach fast review.
- submit adds confirmationId. The same bound author must confirm before 15 minutes, the event,
  coverage expiry and intake close, whichever comes first. Store the guarded proposal and receipt
  atomically. The immutable chain links document digest, two event IDs, contact, assignment, receipt,
  proposal version and decision evidence. Reconcile ambiguous submissions by status (governance.read,
  input containing only id). Never issue a replacement or fall back to generic submission.
- Operator handoff uses the private receipt joined by confirmation_id to the assignment and by
  proposal_id and version to the submitted proposal. Verify the intended reviewer against the
  appointment before disclosing any material. The ordinary proposal audience can still read the
  confirmed proposal document. Keep private risk details and identities out of it. No automatic delivery.
- For non-budget decisions the private record_review function accepts only the exact original
  callback as a bound parameter in a controlled, non-logging operator session. It matches the
  existing signed Slack HTTP ingress digest, fresh event, original human IM, current reviewer,
  assigned DM, receipt and version. The signed text is `review <receipt-uuid> v1 approved` or
  `review <receipt-uuid> v1 rejected`. A relay assertion, copied transcript or caller's claim
  cannot decide. No service, browser or agent has execution rights. The signed evidence import
  path must be verified before live use. Never paste a callback into SQL, logs, chat or Git.
- Only confirmed Board receipts can enter the C2 snapshot. Expose selected, not_selected or
  no_winner only for actual frozen candidates and an independently released matching C1 tally.
  Never infer rejection from absence. A winner is not a spending authorization.

## Release and rollback · 发布与验收

Compare history and back up structure. Apply only private_events_review before deploying the app.
Verify both prefixes, RLS, restricted execution and the new guards. Expect an unauthenticated empty
POST to return 403 with no body. Roll back by disabling the route and restoring the prior application.
Preserve review records and admission guards. Never reopen or replay a lapsed intake.

Run npm test and the disposable database regressions in npm run test:e2e:data. For the two-client
race use the review fixture through the race boundary in an isolated database. Commit the setup,
set the same fixture clock in both sessions and submit the same prepared document and send1 proof
as service_role. Hold the first transaction open. The second must wait and return the same receipt
after commit. Verify one proposal and one receipt. Destroy the database.

本次只验证默认关闭的工程。收件起止、正式轮次、快审负责人和独立授权凭证尚待确认。
例外由本人负责，缺席且无有效代理则暂停。逾期必须经董事会复核，不能续期或转入普通提案。
确认、受理、审核结论、董事会选中和经费批准彼此独立。网站只回读已核验的结论，不拨款、
不建活动、不发消息。合成用例覆盖并发、换绑、改稿、过期、撤回、签名证据和结果撤销。
真实身份、授权渠道、本人决定、生产接收与回读仍需另行验收。
