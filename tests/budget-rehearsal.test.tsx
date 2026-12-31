import { createAdminI18n, type AdminLanguage } from '@/lib/admin/i18n'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { runAdminFormAction } from '@/app/admin/actions'
import { AdminI18nProvider } from '@/components/admin-i18n'
import { BudgetRehearsal } from '@/components/budget-rehearsal'
import { readBudgetRehearsal, type BudgetView } from '@/lib/admin/budget-rehearsal'

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), admin: vi.fn(), cache: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.cache }))
vi.mock('@/lib/email', () => ({}))
vi.mock('@/lib/admin/auth', () => ({ requireAdmin: mocks.admin }))

const actor = '10000000-0000-4000-8000-000000000001'
const permit = '20000000-0000-4000-8000-000000000001'
const replacement = '20000000-0000-4000-8000-000000000002'
const empty: BudgetView = { simulationOnly: true, permit, run: 0, available: null, reviewedAt: null, rounds: [] }
const current: BudgetView = {
  ...empty, run: 1, available: 1000,
  rounds: [
    { slot: 1, requested: 600, outcome: 'reserved', held: 600 },
    { slot: 2, requested: 600, outcome: 'manual_review', held: 0 },
    { slot: 3, requested: 400, outcome: 'pending', held: 0 },
  ],
}
const completed: BudgetView = {
  ...current, rounds: [...current.rounds.slice(0, 2), { slot: 3, requested: 400, outcome: 'reserved', held: 400 }],
}
function display(state: BudgetView, language: AdminLanguage = 'en') {
  const panel = (view: BudgetView, locale: AdminLanguage) => (
    <AdminI18nProvider language={locale}><BudgetRehearsal state={view} t={createAdminI18n(locale).t}/></AdminI18nProvider>
  )
  const { rerender } = render(panel(state, language))
  return (view: BudgetView, locale = language) => rerender(panel(view, locale))
}
function form(name: string) {
  return new FormData(screen.getByRole('button', { name }).closest('form')!)
}
const submit = (data: FormData) => runAdminFormAction({ status: 'idle', message: '' }, data)
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('FOUNDATION_BUDGET_REHEARSAL_ENABLED', 'true')
  mocks.admin.mockResolvedValue({ user: { id: actor }, service: { rpc: mocks.rpc } })
})
afterEach(() => vi.unstubAllEnvs())

function reviewState(first: number): BudgetView {
  return { ...current, rounds: [first, 1000 - first].map((amount, i) =>
    ({ slot: i + 1, requested: amount, held: amount, outcome: 'reserved' })) }
}

it.each([
  { operation: 'open', before: empty, after: empty, values: ['1000', '500,500'] },
  { operation: 'reserve', before: current, after: current, values: [] },
  { operation: 'review', before: reviewState(500), after: reviewState(980), values: ['1000', '0'] },
])('keeps $operation inputs across language changes but clears them on permit replacement', ({ before, after, values }) => {
  const refresh = display(before)
  const activeForm = () => screen.getByRole('button').closest('form')!
  screen.queryAllByRole('textbox').forEach((input, i) => fireEvent.change(input, { target: { value: values[i] } }))
  screen.getAllByRole('checkbox').forEach(box => fireEvent.click(box))
  expect(activeForm().checkValidity()).toBe(true)
  const original = [...new FormData(activeForm())]

  refresh({ ...before }, 'zh')
  expect([...new FormData(activeForm())]).toEqual(original)
  refresh({ ...after, permit: replacement }, 'zh')
  expect(new FormData(activeForm()).get('permit')).toBe(replacement)
  expect(activeForm().checkValidity()).toBe(false)
  screen.queryAllByRole('textbox').forEach(input => expect(input).toHaveValue(''))
  screen.getAllByRole('checkbox').forEach(box => expect(box).not.toBeChecked())
})

it('isolates pending submissions and late feedback from a replacement permit', async () => {
  const pending = Promise.withResolvers<{ data: null }>()
  mocks.rpc.mockReturnValueOnce(pending.promise)
  const refresh = display(current)
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button'))
  expect(screen.getByRole('button')).toBeDisabled()
  refresh({ ...current, permit: replacement })
  expect(screen.getByRole('button')).toBeEnabled()
  fireEvent.click(screen.getByRole('checkbox'))
  await act(async () => { pending.resolve({ data: null }) })
  expect(mocks.rpc).toHaveBeenCalledWith('budget_rehearsal', expect.objectContaining({ p_permit: permit }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('checkbox')).toBeChecked()
})

it('defaults off for both reads and old forms, and rejects unauthenticated requests', async () => {
  display(current)
  const data = form('Simulate round 3')
  data.set('confirm','yes')
  vi.stubEnv('VERCEL', undefined)
  vi.stubEnv('FOUNDATION_BUDGET_REHEARSAL_ENABLED', undefined)
  expect(await readBudgetRehearsal()).toBeNull()
  expect((await submit(data)).status).toBe('error')
  expect(mocks.admin).not.toHaveBeenCalled()
  vi.stubEnv('FOUNDATION_BUDGET_REHEARSAL_ENABLED', 'true')
  mocks.admin.mockRejectedValue(new Error('session missing'))
  await expect(readBudgetRehearsal()).rejects.toThrow()
  expect((await submit(form('Simulate round 3'))).status).toBe('error')
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('only renders a scoped simulation projection and never fetches real balances', async () => {
  for (const data of [null, { ...current, simulationOnly: false }, { ...current, ballot: [] },
    { ...current, available: 500 }, { ...current, reviewedAt: '2030-01-01T00:00:00Z' }]) {
    mocks.rpc.mockResolvedValueOnce({ data })
    expect(await readBudgetRehearsal()).toBeNull()
  }
  mocks.rpc.mockResolvedValueOnce({ data: current })
  expect(await readBudgetRehearsal()).toEqual(current)
  expect(mocks.rpc).toHaveBeenLastCalledWith('budget_rehearsal', { p_actor: actor, p_action: 'view' })
})

it('freezes only whole simulated cents and rejects malformed lists and actor overrides', async () => {
  display(empty)
  function opening() {
    const data = form('Freeze new simulated requests')
    data.set('available','1000')
    data.set('confirm','yes')
    data.set('requests','600, 600, 400')
    return data
  }
  for (const invalid of ['',' ','1','1,','1, ,2','+1,9','0.5,10','-1,0','1e3,10','0,1000001','1,'.repeat(10)+'2']) {
    const data = opening()
    data.set('requests', invalid)
    expect((await submit(data)).status).toBe('error')
  }
  for (const key of ['available','actor','event_id','poll_id','snapshot_id','currency','operator']) {
    const data = opening()
    data.append(key,actor)
    expect((await submit(data)).status).toBe('error')
  }
  expect(mocks.rpc).not.toHaveBeenCalled()
  mocks.rpc.mockResolvedValue({data:{ simulationOnly: true, action:'open', run:1 }})
  expect((await submit(opening())).status).toBe('success')
  expect(mocks.rpc).toHaveBeenCalledWith('budget_rehearsal', {
    p_actor: actor, p_action:'open', p_run:0, p_permit:permit, p_available:1000, p_requests:[600,600,400],
  })
})

it('uses a frozen slot, refuses silent or unverified writes and cannot review pending work', async () => {
  display(current)
  expect(screen.queryByRole('button', { name:'Record simulation check' })).toBeNull()
  expect((await submit(form('Simulate round 3'))).status).toBe('error')
  expect(mocks.rpc).not.toHaveBeenCalled()
  for (const response of [null,{simulationOnly:false,run:1,action:'reserve'},{simulationOnly:true,run:2,action:'reserve'}]) {
    const data = form('Simulate round 3')
    data.set('confirm','yes')
    mocks.rpc.mockResolvedValueOnce({data:response})
    expect((await submit(data)).status).toBe('error')
  }
  expect(mocks.cache).not.toHaveBeenCalled()
  expect(mocks.rpc).toHaveBeenLastCalledWith('budget_rehearsal', {
    p_actor:actor, p_action:'reserve', p_run:1, p_permit:permit, p_slot:3,
  })
})

it.each([
  ['en', 'Declaration recorded for the simulated budget check on behalf of Admin. Verify the independent review separately.'],
  ['zh', '已记录代 Admin 核对模拟预算的声明。请另行核实独立审核记录。'],
] as const)('shows the dated declaration without certifying independent review in %s', (language, message) => {
  const reviewedAt = '2030-01-01T00:00:00Z'
  display({ ...completed, reviewedAt }, language)
  expect(screen.getByText(`${message} · ${reviewedAt}`)).toBeVisible()
  expect(screen.queryByText(/Mac mini Codex/)).toBeNull()
})

it('requires a delegated review declaration and submits independently entered totals', async () => {
  display(completed)
  function review() {
    const data = form('Record simulation check')
    data.set('held','1000')
    data.set('manual','1')
    data.set('confirm','yes')
    return data
  }
  expect((await submit(review())).status).toBe('error')
  expect(mocks.rpc).not.toHaveBeenCalled()
  const data = review()
  data.set('operator','mac_mini_codex_for_admin')
  mocks.rpc.mockResolvedValue({data:{ simulationOnly:true,action:'review',run:1 }})
  expect((await submit(data)).status).toBe('success')
  expect(mocks.rpc).toHaveBeenCalledWith('budget_rehearsal', {
    p_actor:actor,p_action:'review',p_run:1,p_permit:permit,p_held:1000,p_manual:1,p_operator:'mac_mini_codex_for_admin',
  })
  expect(mocks.cache).toHaveBeenCalledWith('/admin/gather')
})
