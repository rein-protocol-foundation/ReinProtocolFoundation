import 'server-only'
import { z } from 'zod'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { requireSecretClient } from '@/lib/supabase/secret'

const kind = z.enum(['photo', 'anonymous_feedback', 'venue_record'])
const list = z.object({
  title: z.string(), grant: z.uuid(), lead: z.boolean(), reviewer: z.boolean(),
  items: z.array(z.object({
    id: z.uuid(), kind, confirmedAt: z.string(), acceptedAt: z.string().nullable(),
    expired: z.boolean(), revoked: z.boolean(),
  })),
})
export type MaterialList = z.infer<typeof list>
export type MaterialPreview = { facts: string, permission: string, evidence: string }

export async function materialRequest(event: string, action: string, args: Record<string, unknown> = {}) {
  if (!z.uuid().safeParse(event).success) return null
  const client = await createSupabaseServerClient()
  if (!client) return null
  const { data: { user }, error } = await client.auth.getUser()
  if (error || !user) return null
  // The service-only RPC checks the current assignment under lock. No admin
  // status, posted identity, forwarded profile or URL grants access.
  const result = await requireSecretClient().rpc('event_material_action', {
    ...args, p_event: event, p_actor: user.id, p_action: action,
  })
  return result.error ? null : result.data
}

export async function listMaterials(event: string) {
  const parsed = list.safeParse(await materialRequest(event, 'list'))
  return parsed.success ? parsed.data : null
}

const required = (max: number) => z.string().trim().min(1).max(max)
export async function submission(form: FormData) {
  const parsed = z.object({
    kind, facts: required(2000), permission: required(500), confirmed: z.literal('on'),
  }).safeParse(Object.fromEntries(form))
  if (!parsed.success) return null
  const { kind: type, facts, permission } = parsed.data
  const file = form.get('photo')
  let evidence: string
  if (type === 'photo') {
    if (!(file instanceof File) || !file.size || file.size > 1024 * 1024 || form.get('evidence')) return null
    const bytes = Buffer.from(await file.arrayBuffer())
    const jpeg = file.type === 'image/jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
    const png = file.type === 'image/png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    if (!jpeg && !png) return null
    evidence = 'data:' + file.type + ';base64,' + bytes.toString('base64')
  } else {
    const text = required(4000).safeParse(form.get('evidence'))
    if (!text.success || (file instanceof File && file.size)) return null
    evidence = text.data
  }
  return { p_kind: type, p_payload: { facts, permission, evidence }, p_confirmed: true }
}
