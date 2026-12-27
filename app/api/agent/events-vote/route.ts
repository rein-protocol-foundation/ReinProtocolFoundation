import { z } from 'zod'
import { readRawBody } from '@/app/api/identity/_http'
import { verifySlackSignature } from '@/lib/agent/assertions'
import { hashServiceCredential } from '@/lib/agent/credentials'
import { authenticateCaller, readCallerHeaders } from '@/lib/agent/service-callers'
import { requireSecretClient } from '@/lib/supabase/secret'

const headers = { 'Cache-Control': 'private, no-store' }
const deny = (status: number) => new Response(null, { status, headers })
const timestamp = z.string().regex(/^[1-9]\d{9}\.\d{6}$/)
const callback = z.object({
  type: z.literal('event_callback'),
  team_id: z.string().regex(/^T[A-Z0-9]+$/),
  event_id: z.string().regex(/^Ev[A-Z0-9]+$/),
  event: z.object({
    type: z.literal('message'), channel_type: z.literal('im'),
    user: z.string().regex(/^[UW][A-Z0-9]+$/), channel: z.string().regex(/^D[A-Z0-9]+$/),
    ts: timestamp, text: z.string().max(128),
    bot_id: z.never().optional(), subtype: z.never().optional(), edited: z.never().optional(),
    hidden: z.never().optional(), thread_ts: z.never().optional(),
  }),
})

// Validate the projection a second time at the outbound boundary. Never relay
// database rows, error details, choices, identities or the incoming message.
const decision = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('winner'), winner: z.uuid() }),
  z.strictObject({ outcome: z.literal('no_winner'), winner: z.null() }),
])
const recorded = z.strictObject({ recorded: z.literal(true) })
const responses = {
  approve: recorded, abstain: recorded,
  candidates: z.strictObject({
    candidates: z.record(z.uuid(), z.strictObject({ version: z.int().positive(), title: z.string() })),
    maxApprovalsPerVoter: z.literal(1),
  }),
  summary: z.strictObject({
    decision, counts: z.record(z.uuid(), z.int().nonnegative()), abstentions: z.int().nonnegative(),
  }),
  result: z.strictObject({ decision }),
}
const command = z.union([
  z.tuple([z.literal('events'), z.uuid(), z.literal('approve'), z.uuid()]),
  z.tuple([z.literal('events'), z.uuid(), z.enum(['abstain', 'candidates', 'summary', 'result'])]),
])

// A private forwarding adapter must retain Slack's exact body and signature.
// A machine credential or a generic relay assertion cannot choose a user's vote.
export async function POST(request: Request) {
  const signingSecret = process.env.REIN_SLACK_SIGNING_SECRET?.trim()
  if (process.env.FOUNDATION_EVENTS_VOTE_ENABLED !== 'true' || !signingSecret) return deny(403)
  const credentials = readCallerHeaders(request)
  if (!credentials) return deny(401)
  try {
    const rawBody = await readRawBody(request)
    if (!rawBody || !verifySlackSignature({
      signingSecret, rawBody, signature: request.headers.get('x-slack-signature'),
      timestamp: request.headers.get('x-slack-request-timestamp'),
    })) return deny(403)
    const parsed = callback.safeParse(JSON.parse(rawBody))
    if (!parsed.success) return deny(400)
    const { event, team_id: workspaceId, event_id: eventId } = parsed.data
    const intent = command.safeParse(event.text.split(' '))
    if (!intent.success) return deny(400)
    const [, roundId, action, candidate] = intent.data
    const auth = await authenticateCaller(request, {
      scope: 'events.vote', platform: 'slack', workspaceId, channelId: event.channel,
    })
    if (!auth.ok || auth.caller.scopes.length !== 1) return deny(403)
    const { data, error } = await requireSecretClient().rpc('events_vote', {
      p_caller: auth.caller.callerId, p_digest: hashServiceCredential(credentials.secret),
      p_input: { roundId, workspaceId, eventId, userId: event.user, channelId: event.channel,
        timestamp: event.ts, action, ...(candidate ? { candidate } : {}) },
    })
    if (error) return deny(503)
    const projection = responses[action].safeParse(data)
    return projection.success ? Response.json(projection.data, { headers }) : deny(403)
  } catch {
    return deny(503)
  }
}
