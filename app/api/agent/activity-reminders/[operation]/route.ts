import { z } from 'zod'
import { hashServiceCredential } from '@/lib/agent/credentials'
import { authenticateCaller, readCallerHeaders } from '@/lib/agent/service-callers'
import { requireSecretClient } from '@/lib/supabase/secret'

const id = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/)
const scope = z.object({ workspaceId: id, pilotId: id, activityId: z.uuid() }).strict()
const key = z.string().regex(/^[a-f0-9]{64}$/)
const receipt = scope.extend({ deliveryKey: key })
const dispatch = receipt.extend({
  revision: z.int().positive(), spaceId: id, leadId: id, hours: z.union([z.literal(24), z.literal(2)]),
  dueAt: z.int().positive(), expiresAt: z.int().positive(),
})

const user = z.string().max(128).regex(/^[UW][A-Z0-9]+$/)
const binding = {
  receiptId: z.uuidv4(), spaceId: z.string().max(128).regex(/^D[A-Z0-9]+$/),
  botUserId: user, leadId: user,
}
const claim = dispatch.extend({ ...binding, peerId: user, verifiedAt: z.int().positive() })
  .refine(input => input.peerId === input.leadId && input.botUserId !== input.leadId)
const confirm = receipt.extend({
  ...binding, attemptId: z.uuidv4(), clientMsgId: z.uuidv4(),
  messageTs: z.string().regex(/^[0-9]{10}[.][0-9]{6}$/),
}).refine(input => input.attemptId === input.clientMsgId)
const operations = { snapshot: scope, dispatch, receipt, claim, confirm } as const

const headers = { 'Cache-Control': 'private, no-store' }
const deny = (status: number) => new Response(null, { status, headers })

// The sender attests a live IM and provider readback. It cannot change the enrolled target.
export async function POST(request: Request, { params }: { params: Promise<{ operation: string }> }) {
  if (process.env.FOUNDATION_ACTIVITY_REMINDERS_ENABLED !== 'true') return deny(403)
  const { operation } = await params
  const delivery = operation === 'claim' || operation === 'confirm'
  if (delivery && process.env.FOUNDATION_ACTIVITY_DELIVERY_ENABLED !== 'true') return deny(403)
  const schema = Object.hasOwn(operations, operation) ? operations[operation as keyof typeof operations] : null
  if (!schema || request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(400)
  const input = schema.safeParse(await request.json().catch(() => null))
  if (!input.success) return deny(400)
  try {
    const credentials = readCallerHeaders(request)
    if (!credentials) return deny(401)
    const auth = await authenticateCaller(request, {
      scope: delivery ? 'activity.delivery' : 'activity.reminders', platform: 'slack', workspaceId: input.data.workspaceId,
    })
    if (!auth.ok || auth.caller.scopes.length !== 1) return deny(403)
    // Recheck the credential digest, exclusive scope and exact allowlists under the DB lock.
    const { data, error } = await requireSecretClient().rpc(delivery ? 'activity_delivery' : 'activity_reminder', {
      p_caller: auth.caller.callerId, p_digest: hashServiceCredential(credentials.secret),
      p_action: operation, p_input: input.data,
    })
    if (error) return deny(503)
    if (data?.ok !== true) return deny(403)
    return Response.json(data, { headers })
  } catch {
    return deny(503)
  }
}
