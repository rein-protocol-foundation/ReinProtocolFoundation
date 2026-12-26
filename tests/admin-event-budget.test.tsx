import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AdminI18nProvider } from '@/components/admin-i18n'
import { runAdminFormAction } from '@/app/admin/actions'
import EditEventPage from '@/app/admin/(dashboard)/gather/[id]/page'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(), from: vi.fn(), revalidate: vi.fn(),
  rpc: vi.fn(), read: vi.fn(),
}))
vi.mock('@/lib/admin/auth', () => ({ requireAdmin: mocks.requireAdmin }))
vi.mock('@/lib/admin/i18n-server', () => ({ getAdminI18n: () => ({ t: (key: string) => key, locale: 'en-US' }) }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/lib/email', () => ({}))

const id = '11111111-1111-4111-8111-111111111111'
const revision = '22222222-2222-4222-8222-222222222222'
const params = Promise.resolve({ id })
const submit = (form: FormData) => runAdminFormAction({ status: 'idle', message: '' }, form)

function fields(amount: string, currency: string) {
  const form = new FormData()
  form.set('_admin_action', 'save_event_budget')
  form.set('event_id', id)
  form.set('budget_revision', revision)
  form.set('amount_minor', amount)
  form.set('currency', currency)
  return form
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAdmin.mockResolvedValue({ user: { id: 'admin' }, service: { from: mocks.from, rpc: mocks.rpc } })
  mocks.read.mockResolvedValue({ data: null, error: null })
  mocks.rpc.mockResolvedValue({ data: true, error: null })
  mocks.from.mockImplementation((table: string) => {
    if (table === 'events') return { select: () => ({ eq: () => ({ maybeSingle: () => ({
      data: { id, title: 'Fixture', format: 'online', timezone: 'UTC', relationship: 'Independent' },
    }) }) }) }
    if (table !== 'event_budgets') throw new Error('Unexpected table')
    return {
      select: () => ({ eq: (key: string, value: string) => ({ maybeSingle: () => mocks.read(key, value) }) }),
    }
  })
})

describe('private event planning', () => {
  it.each([null, 0, 100])('reads %s and saves the budget separately from the public event', async amount => {
    if (amount !== null) mocks.read.mockResolvedValue({ data: { amount_minor: amount, currency: 'USD', revision } })
    render(<AdminI18nProvider language="en">{await EditEventPage({ params })}</AdminI18nProvider>)
    expect(mocks.read).toHaveBeenCalledWith('event_id', id)
    const button = screen.getByRole('button', { name: 'Save private budget' })
    const form = new FormData(button.closest('form')!)
    expect(form.get('amount_minor')).toBe(amount === null ? '' : String(amount))
    expect(form.get('currency')).toBe(amount === null ? '' : 'USD')
    expect(form.has('title')).toBe(false)
    form.set('amount_minor', ' ' + (amount ?? 100) + ' ')
    form.set('currency', ' usd ')
    expect(await submit(form)).toMatchObject({ status: 'success' })
    expect(mocks.rpc).toHaveBeenCalledWith('save_event_budget', {
      p_event_id: id, p_actor_id: 'admin', p_revision: amount === null ? null : revision,
      p_amount_minor: amount ?? 100, p_currency: 'USD',
    })
    expect(mocks.revalidate.mock.calls).toEqual([[`/admin/gather/${id}`]])
  })

  it('clears only the specified event when both fields are explicitly blank', async () => {
    expect(await submit(fields(' ', ''))).toMatchObject({ status: 'success' })
    expect(mocks.rpc).toHaveBeenCalledWith('save_event_budget', {
      p_event_id: id, p_actor_id: 'admin', p_revision: revision, p_amount_minor: null, p_currency: null,
    })
  })

  it('rejects a stale save and never trusts an actor supplied by the form', async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null })
    const form = fields('100', 'USD')
    form.set('p_actor_id', 'someone-else')
    expect(await submit(form)).toMatchObject({ status: 'error', message: expect.stringContaining('budget changed') })
    expect(mocks.rpc).toHaveBeenCalledWith('save_event_budget', expect.objectContaining({ p_actor_id: 'admin' }))
  })

  it.each([['0', ''], ['', 'USD'], ['-1', 'USD'], ['1.2', 'USD'], ['1e2', 'USD'],
    ['2147483648', 'USD'], ['100', 'U1D']])('rejects %s / %s before storage', async (amount, currency) => {
    expect(await submit(fields(amount, currency))).toMatchObject({ status: 'error' })
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('never treats missing or duplicated controls as a clear', async () => {
    const missing = fields('', '')
    missing.delete('currency')
    const duplicate = fields('', '')
    duplicate.append('amount_minor', '100')
    const stale = fields('', '')
    stale.delete('budget_revision')
    const ambiguous = fields('', '')
    ambiguous.append('event_id', revision)
    for (const form of [missing, duplicate, stale, ambiguous]) expect((await submit(form)).status).toBe('error')
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('checks administrator access on both read and save', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Denied'))
    await expect(EditEventPage({ params })).rejects.toThrow('Denied')
    expect((await submit(fields('100', 'USD'))).status).toBe('error')
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('keeps the event editor usable without presenting a failed read as an empty budget', async () => {
    mocks.read.mockResolvedValue({ error: { message: 'private error' }, data: null })
    render(<AdminI18nProvider language="en">{await EditEventPage({ params })}</AdminI18nProvider>)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load')
    expect(screen.queryByRole('button', { name: 'Save private budget' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Save event' })).toBeEnabled()
  })

  it('does not claim a failed write or echo database details', async () => {
    mocks.rpc.mockResolvedValue({ error: { message: 'private error' } })
    const result = await submit(fields('100', 'USD'))
    expect(result.status).toBe('error')
    expect(result.message).not.toContain('private error')
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })
})
