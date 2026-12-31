import 'server-only'
import { rehearsalEnabled } from '@/lib/admin/rehearsal-release'
import { z } from 'zod'
import { requireAdmin } from '@/lib/admin/auth'
import { revalidatePath } from 'next/cache'

const instant = z.iso.datetime({ offset: true })
const hours = z.union([z.literal(24), z.literal(2)])
const active = z.strictObject({
  simulationOnly: z.literal(true), phase: z.enum(['ready', 'active', 'handoff', 'cancelled']),
  owner: z.boolean(), lead: z.boolean(), alternate: z.boolean(), expired: z.literal(false),
  version: z.int().positive(), until: instant, start: instant, zone: z.string(),
  slots: z.array(z.strictObject({ hours, due: instant, available: z.boolean(), canDelay: z.boolean() })).length(2),
  receipts: z.array(z.strictObject({
    hours, due: instant, simulatedAt: instant, version: z.int().positive(), simulationOnly: z.literal(true),
  })),
})
const projection = z.union([active, z.strictObject({
  simulationOnly: z.literal(true), expired: z.literal(true), version: z.int().positive(),
})])
export type Rehearsal = z.infer<typeof active>
export type RehearsalView = z.infer<typeof projection>

const enabled = () => rehearsalEnabled('reminder')
const unavailable = 'This rehearsal is unavailable or changed. Reload the event.'

export async function readRehearsal(event: string) {
  if (!enabled()) return null
  const { user, service } = await requireAdmin()
  if (!enabled()) return null
  const { data, error } = await service.rpc('reminder_rehearsal', {
    p_actor: user.id, p_event: event, p_action: 'view',
  })
  if (!enabled()) return null
  if (!error && data === null) return null
  const parsed = projection.safeParse(data)
  return error || !parsed.success ? 'unavailable' as const : parsed.data
}

const fields = { event_id: z.uuid(), version: z.string().regex(/^[1-9]\d{0,8}$/) }
const command = z.discriminatedUnion('operation', [
  z.strictObject({ ...fields, operation: z.enum(['start', 'restore', 'accept', 'release']), confirm: z.literal('yes') }),
  z.strictObject({ ...fields, operation: z.enum(['offer', 'cancel']) }),
  z.strictObject({ ...fields, operation: z.enum(['delay', 'simulate']), hours: z.enum(['24', '2']) }),
  z.strictObject({ ...fields, operation: z.literal('reschedule'),
    start: z.iso.datetime({ local: true, precision: -1 }).regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/) }),
])

export async function changeRehearsal(form: FormData) {
  if (!enabled()) throw new Error(unavailable)
  const { user, service } = await requireAdmin()
  const entries = [...form.entries()].filter(([key]) => !key.startsWith('$ACTION_'))
  const parsed = command.safeParse(Object.fromEntries(entries))
  if (!parsed.success || entries.length !== new Set(entries.map(([key]) => key)).size) {
    throw new Error('Confirm the rehearsal action and check the fields.')
  }
  if (!enabled()) throw new Error(unavailable)
  const input = parsed.data
  const { data, error } = await service.rpc('reminder_rehearsal', {
    p_event: input.event_id, p_actor: user.id, p_version: Number(input.version), p_action: input.operation,
    p_hours: 'hours' in input ? Number(input.hours) : null,
    p_start: 'start' in input ? input.start + ':00Z' : null,
  })
  if (error || data?.simulationOnly !== true || data.version !== Number(input.version) + 1) {
    throw new Error(unavailable)
  }
  revalidatePath('/admin/gather/' + input.event_id)
}
