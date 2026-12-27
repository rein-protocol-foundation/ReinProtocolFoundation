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

const headers = { 'Cache-Control': 'private, no-store' }
const deny = (status: number) => new Response(null, { status, headers })

// Machine intake only. Never accept a destination, message, clock, role or human proof here.
export async function POST(request: Request, { params }: { params: Promise<{ operation: string }> }) {
  if (process.env.FOUNDATION_ACTIVITY_REMINDERS_ENABLED !== 'true') return deny(403)
  const { operation } = await params
  const schema = operation === 'snapshot' ? scope : operation === 'dispatch' ? dispatch : operation === 'receipt' ? receipt : null
  if (!schema || request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(400)
  const input = schema.safeParse(await request.json().catch(() => null))
  if (!input.success) return deny(400)
  try {
    const credentials = readCallerHeaders(request)
    if (!credentials) return deny(401)
    const auth = await authenticateCaller(request, {
      scope: 'activity.reminders', platform: 'slack', workspaceId: input.data.workspaceId,
    })
    if (!auth.ok || auth.caller.scopes.length !== 1) return deny(403)
    // Recheck the credential digest, exclusive scope and exact allowlists under the DB lock.
    const { data, error } = await requireSecretClient().rpc('activity_reminder', {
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
