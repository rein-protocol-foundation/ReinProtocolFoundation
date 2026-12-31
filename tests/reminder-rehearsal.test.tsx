import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { runAdminFormAction } from '@/app/admin/actions'
import { AdminI18nProvider } from '@/components/admin-i18n'
import { ReminderRehearsal } from '@/components/reminder-rehearsal'
import { readRehearsal, type Rehearsal } from '@/lib/admin/reminder-rehearsal'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), getUser: vi.fn(), admin: vi.fn(), update: vi.fn(), cache: vi.fn(), upsert: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.cache }))
vi.mock('@/lib/email', () => ({}))
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser } }),
}))
vi.mock('@/lib/supabase/secret', () => ({
  requireSecretClient: () => ({
    from: (table: string) => {
      if (table !== 'admin_users') throw new Error('Unexpected table')
      return { update: mocks.update, upsert: mocks.upsert }
    },
    rpc: mocks.rpc,
  }),
}))

const id = '30000000-0000-4000-8000-000000000001'
const actor = '10000000-0000-4000-8000-000000000001'
const at = '2031-01-03T10:00:00+00:00'
const state: Rehearsal = {
  phase: 'active', owner: true, lead: true, alternate: false, version: 4, simulationOnly: true,
  start: at, until: at, expired: false, zone: 'UTC', receipts: [],
  slots: [{ hours: 24, due: at, available: true, canDelay: true }, { hours: 2, due: at, available: true, canDelay: true }],
}
function display(fields: Partial<Rehearsal> | { expired: true } = {}) {
  render(<AdminI18nProvider language="en">
    <ReminderRehearsal event={id} state={fields.expired ? { simulationOnly: true, expired: true, version: 4 } : { ...state, ...fields }} t={value => value}/>
  </AdminI18nProvider>)
}
const form = (name: string) => new FormData(screen.getAllByRole('button', { name })[0].closest('form')!)
const submit = (data: FormData) => runAdminFormAction({ status: 'idle', message: '' }, data)

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('FOUNDATION_REMINDER_REHEARSAL_ENABLED', 'true')
  mocks.getUser.mockResolvedValue({ data: { user: { id: actor, email: 'fixture@example.invalid' } } })
  vi.stubEnv('ADMIN_EMAILS', '')
  mocks.update.mockImplementation(values => {
    expect(values).toEqual({ email: 'fixture@example.invalid', last_seen_at: expect.any(String) })
    const filters: unknown[] = []
    return {
      eq(key: string, value: unknown) { filters.push([key, value]); return this },
      select(key: string) {
        expect(key).toBe('active')
        expect(filters).toEqual([['user_id', actor], ['active', true]])
        return { maybeSingle: mocks.admin }
      },
    }
  })
  mocks.admin.mockResolvedValue({ data: { active: true } })
  mocks.rpc.mockResolvedValue({ data: { simulationOnly: true, version: 5 } })
})
afterEach(() => vi.unstubAllEnvs())

it('defaults off for reads and stale forms', async () => {
  display()
  vi.stubEnv('VERCEL', undefined)
  vi.stubEnv('FOUNDATION_REMINDER_REHEARSAL_ENABLED', undefined)
  expect(await readRehearsal(id)).toBeNull()
  expect((await submit(form('Record simulated reminder'))).status).toBe('error')
  expect(mocks.getUser).not.toHaveBeenCalled()
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('requires the verified admin session for both reads and actions', async () => {
  display()
  mocks.admin.mockResolvedValue({ data: { active: false } })
  await expect(readRehearsal(id)).rejects.toThrow()
  expect((await submit(form('Record simulated reminder'))).status).toBe('error')
  mocks.getUser.mockResolvedValue({ data: { user: null } })
  expect((await submit(form('Cancel rehearsal'))).status).toBe('error')
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('refuses a disable between session verification and the conditional write', async () => {
  display()
  const pending = Promise.withResolvers<{ data: null }>()
  const started = Promise.withResolvers<void>()
  mocks.admin.mockImplementationOnce(() => { started.resolve(); return pending.promise })
  const read = readRehearsal(id)
  await started.promise
  expect(mocks.getUser).toHaveBeenCalledOnce()
  pending.resolve({ data: null })
  await expect(read).rejects.toThrow(/NEXT_REDIRECT/)
  mocks.admin.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: { active: true }, error: { code: 'failed' } })
  expect((await submit(form('Record simulated reminder'))).status).toBe('error')
  expect((await submit(form('Cancel rehearsal'))).status).toBe('error')
  expect(mocks.upsert).not.toHaveBeenCalled()
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('retains provisioning only for the configured email allowlist', async () => {
  vi.stubEnv('ADMIN_EMAILS', 'Fixture@EXAMPLE.INVALID')
  mocks.rpc.mockResolvedValueOnce({ data: null })
  expect(await readRehearsal(id)).toBeNull()
  expect(mocks.upsert).toHaveBeenCalledWith({
    user_id: actor, email: 'fixture@example.invalid', active: true, last_seen_at: expect.any(String),
  }, { onConflict: 'user_id' })
  expect(mocks.update).not.toHaveBeenCalled()
})

it('renders the private DTO and accepts only a simulation receipt for the current version', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: state })
  expect(await readRehearsal(id)).toEqual(state)
  display()
  const label = 'Record simulated reminder'
  expect((await submit(form(label))).status).toBe('success')
  expect(mocks.rpc).toHaveBeenLastCalledWith('reminder_rehearsal', {
    p_event: id, p_actor: actor, p_action: 'simulate', p_version: 4, p_start: null, p_hours: 24,
  })
  expect(mocks.cache.mock.calls).toEqual([['/admin/gather/' + id]])
  for (const data of [null, { version: 5, status: 'accepted' }, { simulationOnly: true, version: 6 }]) {
    mocks.rpc.mockResolvedValueOnce({ data })
    expect((await submit(form(label))).status).toBe('error')
  }
  mocks.rpc.mockResolvedValueOnce({ data: { ...state, privateReference: 'hidden' } })
  expect(await readRehearsal(id)).toBe('unavailable')
  mocks.rpc.mockResolvedValueOnce({ error: { message: 'sensitive' } })
  expect(await submit(form(label))).not.toHaveProperty('message', 'sensitive')
})

it('hides plans and receipts from unappointed and expired administrators', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null })
  expect(await readRehearsal(id)).toBeNull()
  const expired = { simulationOnly: true, expired: true, version: 7 } as const
  mocks.rpc.mockResolvedValueOnce({ data: { ...expired, receipts: [{ due: at }] } })
  expect(await readRehearsal(id)).toBe('unavailable')
  mocks.rpc.mockResolvedValueOnce({ data: expired })
  const result = await readRehearsal(id)
  expect(result).toEqual(expired)
  if (!result || result === 'unavailable') throw new Error('expected release control')
  const view = render(<AdminI18nProvider language="en">
    <ReminderRehearsal event={id} state={result} t={value => value}/>
  </AdminI18nProvider>)
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Release draft protection' })).toBeEnabled()
  expect(view.container.innerHTML).not.toMatch(/UTC|simulated start|receipts|hours before|2031-01/i)
})

it('rejects recipient, actor, publication, duplicate and invalid form inputs', async () => {
  display()
  for (const [key, value] of [['actor', actor], ['event_id', id], ['lead', 'another'],
    ['publication_status', 'published'], ['version', '5'], ['hours', '2']]) {
    const fields = form('Record simulated reminder')
    fields.append(key, value)
    expect((await submit(fields)).status).toBe('error')
  }
  for (const value of ['', '2031-02-30T10:20', '2031-01-01T00:00Z', 'bad']) {
    const data = form('Change simulated start')
    data.set('start', value)
    expect((await submit(data)).status).toBe('error')
  }
  expect(mocks.rpc).not.toHaveBeenCalled()
  const data = form('Change simulated start')
  data.set('start', '2031-01-05T00:30')
  expect((await submit(data)).status).toBe('success')
  expect(mocks.rpc).toHaveBeenCalledWith('reminder_rehearsal', expect.objectContaining({ p_start: '2031-01-05T00:30:00Z' }))
})

it.each([
  ['Start rehearsal', { phase: 'ready' }], ['Accept handoff', { phase: 'handoff', lead: false, owner: false }],
  ['Restore as a new version', { phase: 'cancelled' }], ['Release draft protection', { expired: true }],
] as const)('requires explicit consent for %s', async (label, fields) => {
  display(fields)
  expect(screen.queryByText('Record simulated reminder')).toBeNull()
  expect((await submit(form(label))).status).toBe('error')
  expect(mocks.rpc).not.toHaveBeenCalled()
  const confirmed = form(label)
  confirmed.set('confirm', 'yes')
  expect((await submit(confirmed)).status).toBe('success')
})
