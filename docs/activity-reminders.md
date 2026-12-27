# Private Gather reminder intake

This boundary persists intent. It does not schedule, contact a provider, grant eligibility, approve events or authorize spending. No event is enrolled by migration. It is independent of proposal decisions, budgets and materials.

## Authorization and lifecycle

The three POST handlers under `/api/agent/activity-reminders/` are closed unless `FOUNDATION_ACTIVITY_REMINDERS_ENABLED` is exactly `true`. Do not enable this as part of a deployment. A separate authorized rollout would also require the following.

- A dedicated enabled caller with only `activity.reminders`, one exact Slack workspace and an explicit list of private spaces. The credential is checked at the HTTP boundary and its digest rechecked under the database lock. No wildcard, human assertion or existing governance caller grants enrollment.
- A trusted operator must independently verify the private space, permission, approval, lead acceptance and expiry before provisioning a pilot. Record their references, the exact event, publication timestamp and session, the binding ID and contact ID, and the one permitted caller. These records are private. There is no HTTP enrollment, listing or approval endpoint. A draft, an event becoming public, or an accepted proposal alone is insufficient.
- One stable space per event. A change of lead requires a pending handoff with acceptance cleared, followed by independently recorded fresh acceptance. The current Slack binding and active Contributor role are checked again under lock. Cancellation and completion are terminal. A new publication cannot inherit the prior approval. Missing or invalid authority prevents intake.
- A one-hour delay requires an operator to verify that the current lead explicitly requested that slot in the bound space. An ordinary message is insufficient. The database-only snooze branch checks the live ingress proof by request ID, lead, caller, version, slot, expiry and unsent deadline. Keep the original leadId, startsAt and timeZone on the delay. Only matching start and zone apply the hour, even after an accepted handoff. Rescheduling never restores the allowance or targets the previous lead. Neither the machine caller nor a chat tool can approve a delay.

## Contract and recovery

Every request includes workspaceId, pilotId and activityId (canonical Gather UUID). No wildcard or lookup by title. Snapshot uses the recorded session and event timezone. Dispatch accepts only a matching revision, spaceId, leadId, hours, dueAt, expiresAt and deliveryKey. The key hashes the JSON array of the scope hash, start epoch milliseconds and elapsed hours. The scope hash uses the JSON array of workspaceId, pilotId and activityId. Both hashes are lowercase SHA-256 hex. The 24- and 2-hour slots defer local quiet time from 21:00 until 09:00. The acceptance window is at most 90 seconds and ends before the activity starts.

After an ambiguous write use receipt with the original scope and deliveryKey. Acceptance means durable intake only. A stale queued item is rejected when a changed projection is observed. There is no delivery worker. A future sender must recheck the live projection, caller, approval, lead, channel, time window, quiet time and receipt under lock immediately before delivery, reconcile uncertainty by the same key, and require verified provider evidence before recording delivery. Never replay a missed slot.

For rollback, keep the feature disabled and revert the application first. Retain the scoped records and audit history. Do not remove history to reconcile unrelated migration timestamps.

## Verification

The route tests exercise disabled, credential and strict input boundaries. The isolated database suite uses synthetic events and rolls back. It covers live role loss, delays, rescheduling, private handoff, terminal cancellation and deduplication. These tests do not establish production enrollment or delivery.
