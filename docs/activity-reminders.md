# Private Gather reminder intake

This boundary persists intent, one-time permits and scoped channel evidence. It does not schedule, contact a provider, grant eligibility, approve events or authorize spending. No event is enrolled by migration. It is independent of proposal decisions, budgets and materials.

## Authorization and lifecycle

The three intake POST handlers under `/api/agent/activity-reminders/` are closed unless `FOUNDATION_ACTIVITY_REMINDERS_ENABLED` is exactly `true`. Do not enable this as part of a deployment. A separate authorized rollout would also require the following.

- A dedicated enabled caller with only `activity.reminders`, one exact Slack workspace and an explicit list of private spaces. The credential is checked at the HTTP boundary and its digest rechecked under the database lock. No wildcard, human assertion or existing governance caller grants enrollment.
- A trusted operator must independently verify the private space, permission, approval, lead acceptance and expiry before provisioning a pilot. Record their references, the exact event, publication timestamp and session, the binding ID and contact ID, and the one permitted caller. These records are private. There is no HTTP enrollment, listing or approval endpoint. A draft, an event becoming public, or an accepted proposal alone is insufficient.
- One stable space per event. A change of lead requires a pending handoff with acceptance cleared, followed by independently recorded fresh acceptance. The current Slack binding and active Contributor role are checked again under lock. Cancellation and completion are terminal. A new publication cannot inherit the prior approval. Missing or invalid authority prevents intake.
- A one-hour delay requires an operator to verify that the current lead explicitly requested that slot in the bound space. An ordinary message is insufficient. The database-only snooze branch checks the live ingress proof by request ID, lead, caller, version, slot, expiry and unsent deadline. Keep the original leadId, startsAt and timeZone on the delay. Only matching start and zone apply the hour, even after an accepted handoff. Rescheduling never restores the allowance or targets the previous lead. Neither the machine caller nor a chat tool can approve a delay.

## Contract and recovery

Every request includes workspaceId, pilotId and activityId (canonical Gather UUID). No wildcard or lookup by title. Snapshot uses the recorded session and event timezone. Dispatch accepts only a matching revision, spaceId, leadId, hours, dueAt, expiresAt and deliveryKey. The key hashes the JSON array of the scope hash, start epoch milliseconds and elapsed hours. The scope hash uses the JSON array of workspaceId, pilotId and activityId. Both hashes are lowercase SHA-256 hex. The 24- and 2-hour slots defer local quiet time from 21:00 until 09:00. The acceptance window is at most 90 seconds and ends before the activity starts.

After an ambiguous write use receipt with the original scope and deliveryKey. Acceptance means durable intake only. A stale queued item is rejected when a changed projection is observed. Never replay a missed slot.

## Optional sender boundary

Both the intake switch and `FOUNDATION_ACTIVITY_DELIVERY_ENABLED` must be exactly `true`. A separate trusted sender requires only `activity.delivery`, one workspace and one existing D-prefixed Slack IM. A private operator grant for this event, binding, sender and bot must predate intake. Do not enable either service or provision grants on deployment. Treat unverified IM membership, a different peer after handoff, group spaces and incomplete readback as refusals. No fallback destination or conversation creation is allowed.

- `claim` takes the exact dispatch plus receiptId, botUserId, peerId and verifiedAt in Unix milliseconds. The sender verifies workspace, bot, active human and the single IM peer immediately beforehand. Foundation locks the enrollment, checks the exact accepted receipt and grant, and reruns the current intake authorization and timing checks. The receipt can acquire only one attemptId. The exclusive notAfter deadline is at most three seconds away and is bounded by the original slot, grant, binding and five-second audience freshness. Never reuse, renew or reclaim it.
- Nori alone owns Slack credentials and the fixed text. Persist uncertainty before sending. Use attemptId as client_msg_id. Check the remaining time and all bindings immediately before the one provider call. A timeout, lost permit or unknown result must not produce another send, even on restart. Cancellation can reject a queued item but cannot prove the outcome of an already issued attempt.
- `confirm` accepts only the dedicated sender's authenticated history attestation. Include the original workspaceId, pilotId, activityId, deliveryKey, receiptId, attemptId, spaceId, leadId, botUserId, clientMsgId and Slack messageTs. Verify the exact IM, bot author, unique unedited message, content and client ID against provider history in Nori. Foundation checks the bound attempt, provider timestamp within the permit and unique workspace/channel/timestamp reference. Repeating identical evidence returns the original receipt. Only authenticated readback and confirmation may resume. Delivered denotes an observed channel message, never a read by the recipient.

Foundation trusts this restricted attestor and does not independently fetch Slack history. The authority check and the Slack request are not a distributed transaction. Leave delivery off whenever recipient isolation, clock accuracy, readback or the required cancellation guarantee cannot be established.

For rollback, keep the feature disabled and revert the application first. Retain the scoped records and audit history. Do not remove history to reconcile unrelated migration timestamps.

## Verification

The route tests exercise disabled, credential and strict input boundaries. The isolated database suite uses synthetic events and rolls back. It covers live role loss, delays, rescheduling, private handoff, terminal cancellation and deduplication, one-use claims and evidence reconciliation. These tests do not establish production enrollment or delivery.
