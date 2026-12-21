import { authenticateCaller } from '@/lib/agent/service-callers'
import { requireSecretClient } from '@/lib/supabase/secret'
import { databaseEnvironment } from '@/lib/supabase/database-names'
import { z } from 'zod'

const headers = { 'Cache-Control': 'private, no-store' }
const query = z.object({
  workspace: z.string().regex(/^T[A-Z0-9]+$/),
  channel: z.string().regex(/^[CG][A-Z0-9]+$/),
  offset: z.number().int().min(0).max(10_000_000),
  id: z.uuid().optional(),
}).strict()

// Never grant the sender a general database credential. No arbitrary filters or profile fields.
export async function POST(request: Request) {
  if (databaseEnvironment() !== 'prod') return new Response(null, { status: 403, headers })
  const input = query.safeParse(await request.json().catch(() => null))
  if (!input.success) return new Response(null, { status: 400, headers })
  const { workspace, channel, offset, id } = input.data
  const auth = await authenticateCaller(request, {
    scope: 'weekly.recipients', platform: 'slack', workspaceId: workspace, channelId: channel,
  })
  if (!auth.ok) return new Response(null, { status: 403, headers })
  const db = requireSecretClient()
  let rows = db.from('community_participants').select('id,email', { count: 'exact' })
    .eq('subscription_status', 'subscribed').is('unsubscribed_at', null)
    .not('communications_consent_at', 'is', null)
  if (id) rows = rows.eq('id', id)
  const { data, count, error } = await rows.order('id').range(offset, offset + 499)
  if (error || !data || count == null) return new Response(null, { status: 503, headers })
  return Response.json({ rows: data, total: count }, { headers })
}
