import 'server-only'
import { rehearsalEnabled } from '@/lib/admin/rehearsal-release'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAdmin } from '@/lib/admin/auth'

const enabled = () => rehearsalEnabled('budget')
const unavailable = 'This simulation is unavailable or changed. Reload the page.'
const cents = z.int().min(0).max(1_000_000)
const view = z.strictObject({
  simulationOnly: z.literal(true), permit: z.uuid(), run: z.int().nonnegative(),
  available: cents.nullable(), reviewedAt: z.iso.datetime({ offset: true }).nullable(),
  rounds: z.array(z.strictObject({
    slot: z.int().min(1).max(10), requested: cents, held: cents,
    outcome: z.enum(['pending', 'reserved', 'manual_review', 'no_funding_required']),
  })).max(10),
}).refine(state => {
  if (!state.run) return !state.rounds.length && state.available === null && !state.reviewedAt
  if (state.available === null || state.rounds.length < 2) return false
  return state.rounds.every((r, i) => r.slot === i + 1
    && (r.outcome === 'reserved' ? r.held === r.requested && r.held > 0 : r.held === 0)
    && !(r.outcome === 'pending' && state.reviewedAt))
    && state.rounds.reduce((sum, r) => sum + r.held, 0) <= state.available
})
export type BudgetView = z.infer<typeof view>

export async function readBudgetRehearsal() {
  if (!enabled()) return null
  const { user, service } = await requireAdmin()
  if (!enabled()) return null
  const { data, error } = await service.rpc('budget_rehearsal', { p_actor: user.id, p_action: 'view' })
  if (!enabled()) return null
  const parsed = view.safeParse(data)
  return !error && parsed.success ? parsed.data : null
}

const decimal = z.string().regex(/^(0|[1-9][0-9]{0,6})$/).transform(Number).pipe(cents)
const common = {
  permit: z.uuid(), run: z.string().regex(/^(0|[1-9][0-9]{0,8})$/).transform(Number),
  confirm: z.literal('yes'),
}
const command = z.discriminatedUnion('operation', [
  z.strictObject({
    ...common, operation: z.literal('open'), available: decimal,
    requests: z.string().max(100).transform(list => list.split(',').map(s => s.trim()))
      .pipe(z.array(decimal).min(2).max(10)),
  }),
  z.strictObject({ ...common, operation: z.literal('reserve'), slot: decimal.pipe(z.int().min(1).max(10)) }),
  z.strictObject({
    ...common, operation: z.literal('review'), held: decimal, manual: decimal.pipe(z.int().max(10)),
    operator: z.literal('mac_mini_codex_for_admin'),
  }),
])

export async function changeBudgetRehearsal(form: FormData) {
  if (!enabled()) throw new Error(unavailable)
  const { user, service } = await requireAdmin()
  const entries = [...form.entries()].filter(([key]) => !key.startsWith('$ACTION_'))
  const parsed = command.safeParse(Object.fromEntries(entries))
  if (!parsed.success || new Set(entries.map(([key]) => key)).size !== entries.length) {
    throw new Error('Confirm this simulation and check the whole-cent amounts.')
  }
  if (!enabled()) throw new Error(unavailable)
  const input = parsed.data
  const { data, error } = await service.rpc('budget_rehearsal', {
    p_actor: user.id, p_action: input.operation, p_permit: input.permit, p_run: input.run,
    ...(input.operation === 'open' ? { p_available: input.available, p_requests: input.requests }
      : input.operation === 'reserve' ? { p_slot: input.slot }
      : { p_held: input.held, p_manual: input.manual, p_operator: input.operator }),
  })
  if (error || data?.simulationOnly !== true || data.action !== input.operation
    || data.run !== input.run + Number(input.operation === 'open')) throw new Error(unavailable)
  revalidatePath('/admin/gather')
}
