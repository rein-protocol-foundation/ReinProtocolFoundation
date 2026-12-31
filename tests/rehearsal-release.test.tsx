import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import GatherAdminPage from '@/app/admin/(dashboard)/gather/page'
import { createAdminI18n } from '@/lib/admin/i18n'
import type { rehearsalPlan } from '@/lib/admin/rehearsal-plan'
import { inRehearsalWindow, readRehearsalAvailability, rehearsalEnabled } from '@/lib/admin/rehearsal-release'
import { changeBudgetRehearsal, readBudgetRehearsal } from '@/lib/admin/budget-rehearsal'
import { changeRehearsal, readRehearsal } from '@/lib/admin/reminder-rehearsal'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), active: vi.fn(), locale: vi.fn() }))
vi.mock('@/lib/admin/auth', () => ({ requireAdmin: mocks.auth }))
vi.mock('@/lib/admin/i18n-server', () => ({ getAdminI18n: mocks.locale }))
vi.mock('@/app/admin/actions', () => ({ runAdminFormAction: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// Withdrawal must not require editing tests to keep an expired plan in the application.
let schedule: typeof rehearsalPlan
vi.mock('@/lib/admin/rehearsal-plan', () => ({ get rehearsalPlan() { return schedule } }))

const start = '2026-12-31T06:00:00.000Z'
const end = '2027-01-01T06:00:00.000Z'
const actor = '10000000-0000-4000-8000-000000000001'
const id = '20000000-0000-4000-8000-000000000002'
const budget = 'FOUNDATION_BUDGET_REHEARSAL_ENABLED'
const reminder = 'FOUNDATION_REMINDER_REHEARSAL_ENABLED'
const deployment = {
  NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: 'production',
  VERCEL_REGION: 'iad1', VERCEL_PROJECT_ID: 'prj_fixture', VERCEL_DEPLOYMENT_ID: 'dpl_fixture',
  VERCEL_PROJECT_NAME: 'rein-protocol-foundation', VERCEL_PROJECT_PRODUCTION_URL: 'rein-protocol.org',
  VERCEL_URL: 'rein-protocol-foundation-fixture-agi-studio.vercel.app',
  NEXT_PUBLIC_SITE_URL: 'https://www.rein-protocol.org',
  VERCEL_GIT_PROVIDER: 'github', VERCEL_GIT_REPO_OWNER: 'rein-protocol-foundation',
  VERCEL_GIT_REPO_SLUG: 'ReinProtocolFoundation', VERCEL_GIT_REPO_ID: '1328686299',
  VERCEL_GIT_COMMIT_REF: 'main', VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40),
}
const session = { user: { id: actor }, service: {
  rpc: mocks.rpc,
  from(table: string) {
    if (table === 'events') return { select: () => ({ order: () => ({ data: [] }) }) }
    expect(table).toBe('admin_users')
    return { select(column: string) {
      expect(column).toBe('active')
      return { eq(key: string, value: string) {
        expect([key, value]).toEqual(['user_id', actor])
        return { maybeSingle: mocks.active }
      } }
    } }
  },
} }

beforeEach(() => {
  vi.resetAllMocks()
  schedule = { budget: { start, end }, reminder: { start, end } }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(start))
  for (const [key, value] of Object.entries(deployment)) vi.stubEnv(key, value)
  for (const key of [budget, reminder, 'VERCEL_GIT_PULL_REQUEST_ID', 'DATABASE_ENVIRONMENT']) vi.stubEnv(key, undefined)
  mocks.auth.mockResolvedValue(session)
  mocks.active.mockResolvedValue({ data: { active: true } })
  mocks.locale.mockResolvedValue(createAdminI18n('en'))
  mocks.rpc.mockResolvedValue({ data: null })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('validates each checked-in release independently and allows withdrawal', async () => {
  const source = await vi.importActual<typeof import('@/lib/admin/rehearsal-plan')>('@/lib/admin/rehearsal-plan')
  for (const [key, window] of Object.entries(source.rehearsalPlan)) {
    expect(['budget', 'reminder']).toContain(key)
    expect(inRehearsalWindow(window, Date.parse(window.start))).toBe(true)
  }
  schedule = { reminder: { start, end } }
  expect(rehearsalEnabled('budget')).toBe(false)
  expect(rehearsalEnabled('reminder')).toBe(true)
  schedule = {}
  expect(rehearsalEnabled('budget')).toBe(false)
  expect(rehearsalEnabled('reminder')).toBe(false)
})

it('requires an explicit, canonical UTC window of at most 24 hours and a valid clock', () => {
  const now = Date.parse(start)
  for (const window of [undefined, { start, end: start }, { start: end, end: start },
    { start, end: '2027-01-01T06:00:00.001Z' }, { start: '2026-12-31', end },
    { start, end: 'invalid' }, { start: '2026-12-31T06:00:00+00:00', end }]) {
    expect(inRehearsalWindow(window, now)).toBe(false)
  }
  for (const clock of [NaN, Infinity, now + 0.5]) expect(inRehearsalWindow({ start, end }, clock)).toBe(false)
})

it('checks the fixed start and exclusive end on every request, even across redeployment', () => {
  vi.setSystemTime(Date.parse(start) - 1)
  expect(rehearsalEnabled('budget')).toBe(false)
  vi.setSystemTime(Date.parse(start))
  expect(rehearsalEnabled('budget')).toBe(true)
  vi.stubEnv('DATABASE_ENVIRONMENT', 'prod')
  vi.setSystemTime(Date.parse(end) - 1)
  expect(rehearsalEnabled('reminder')).toBe(true)
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_rebuilt')
  vi.setSystemTime(Date.parse(end))
  expect(rehearsalEnabled('budget')).toBe(false)
  expect(rehearsalEnabled('reminder')).toBe(false)
})

it.each(Object.keys(deployment))('fails closed without %s', key => {
  vi.stubEnv(key, undefined)
  expect(rehearsalEnabled('budget')).toBe(false)
  expect(rehearsalEnabled('reminder')).toBe(false)
})

it.each(Object.entries({
  NODE_ENV: 'development', VERCEL: '0', VERCEL_ENV: 'preview', VERCEL_TARGET_ENV: 'staging',
  VERCEL_PROJECT_NAME: 'different', VERCEL_PROJECT_PRODUCTION_URL: 'rein-protocol.org.example.invalid',
  VERCEL_URL: 'rein-protocol-foundation-fixture-other.vercel.app', NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
  VERCEL_GIT_PROVIDER: 'gitlab', VERCEL_GIT_REPO_OWNER: 'fork', VERCEL_GIT_REPO_SLUG: 'other',
  VERCEL_GIT_REPO_ID: '1', VERCEL_GIT_COMMIT_REF: 'feature', VERCEL_GIT_COMMIT_SHA: 'not-a-commit',
  VERCEL_GIT_PULL_REQUEST_ID: '12', DATABASE_ENVIRONMENT: 'dev',
}))('rejects conflicting %s', (key, value) => {
  vi.stubEnv(key, value)
  expect(rehearsalEnabled('reminder')).toBe(false)
})

it.each(['', 'false', 'TRUE', ' true ', '1', 'invalid'])('respects explicit %j independently', async value => {
  vi.stubEnv(budget, value)
  expect(await readRehearsalAvailability()).toEqual({ budget: { mode: 'off' }, reminder: { mode: 'temporary', end } })
  vi.stubEnv(budget, undefined)
  vi.stubEnv(reminder, value)
  expect(await readRehearsalAvailability()).toEqual({ budget: { mode: 'temporary', end }, reminder: { mode: 'off' } })
})

it('preserves exact true independently of the schedule and never presents it as temporary', async () => {
  vi.stubEnv('VERCEL', undefined)
  vi.setSystemTime(new Date(end))
  vi.stubEnv(reminder, 'true')
  expect(await readRehearsalAvailability()).toEqual({ budget: { mode: 'off' }, reminder: { mode: 'explicit' } })
})

it('shows only an active administrator the read-only status, without a permit or project details', async () => {
  vi.stubEnv(reminder, 'true')
  render(await GatherAdminPage())
  const notice = screen.getByText(/Private simulations/).closest('aside')!
  expect(notice).toHaveTextContent('Private budget simulation · Temporary window open until 2027-01-01 06:00 UTC')
  expect(notice).toHaveTextContent('Private reminder rehearsal · Explicitly enabled')
  expect(notice.textContent).not.toMatch(/fixture|VERCEL|FOUNDATION_|rein-protocol|10000000/)
  expect(within(notice).queryByRole('button')).toBeNull()
  expect(screen.queryByText('Freeze new simulated requests')).toBeNull()
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('budget_rehearsal', { p_actor: actor, p_action: 'view' })
})

it('shows an unavailable status without reasons or a future schedule', async () => {
  mocks.locale.mockResolvedValue(createAdminI18n('zh'))
  vi.stubEnv('VERCEL_ENV', 'preview')
  render(await GatherAdminPage())
  const notice = screen.getByText(/各项须单独授权/).closest('aside')!
  expect(notice).toHaveTextContent('私有预算模拟 · 不可用')
  expect(notice).toHaveTextContent('私有提醒预演 · 不可用')
  expect(notice.textContent).not.toMatch(/UTC|preview|2027/)
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('withholds status on missing, inactive or failed membership and requires login', async () => {
  for (const result of [{ data: null }, { data: { active: false } }, { data: { active: true }, error: {} }]) {
    mocks.active.mockResolvedValueOnce(result)
    expect(await readRehearsalAvailability()).toBeNull()
  }
  mocks.auth.mockRejectedValue(new Error('no session'))
  await expect(readRehearsalAvailability()).rejects.toThrow('no session')
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it.each(['budget', 'reminder'] as const)('still requires authorization and refuses stale %s operations', async kind => {
  const fields = kind === 'budget'
    ? { operation: 'reserve', permit: id, run: '1', slot: '1', confirm: 'yes' }
    : { operation: 'simulate', event_id: id, version: '1', hours: '24' }
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  const read = kind === 'budget' ? readBudgetRehearsal : () => readRehearsal(id)
  const change = kind === 'budget' ? changeBudgetRehearsal : changeRehearsal
  mocks.auth.mockRejectedValueOnce(new Error('no session'))
  await expect(change(form)).rejects.toThrow('no session')
  expect(mocks.rpc).not.toHaveBeenCalled()
  expect(await read()).toBeNull()
  await expect(change(form)).rejects.toThrow(/unavailable/)
  expect(mocks.rpc).toHaveBeenLastCalledWith(kind + '_rehearsal', expect.objectContaining({ p_actor: actor }))
  mocks.rpc.mockImplementationOnce(async () => {
    vi.setSystemTime(new Date(end))
    return { data: kind === 'budget'
      ? { simulationOnly: true, permit: id, run: 0, available: null, reviewedAt: null, rounds: [] }
      : { simulationOnly: true, expired: true, version: 1 } }
  })
  expect(await read()).toBeNull()
  vi.setSystemTime(new Date(start))
  mocks.rpc.mockClear()
  mocks.auth.mockImplementation(async () => {
    vi.setSystemTime(new Date(end))
    return session
  })
  await expect(change(form)).rejects.toThrow(/unavailable/)
  vi.setSystemTime(new Date(start))
  expect(await read()).toBeNull()
  expect(mocks.rpc).not.toHaveBeenCalled()
  mocks.auth.mockClear()
  await expect(change(form)).rejects.toThrow(/unavailable/)
  expect(mocks.auth).not.toHaveBeenCalled()
})
