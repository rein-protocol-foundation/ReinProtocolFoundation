import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AdminI18nProvider } from '@/components/admin-i18n'
import { runAdminFormAction } from '@/app/admin/actions'
import EditEventPage from '@/app/admin/(dashboard)/gather/[id]/page'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(), from: vi.fn(), audit: vi.fn(), revalidate: vi.fn(),
  upsert: vi.fn(), clear: vi.fn(), read: vi.fn(),
}))
vi.mock('@/lib/admin/auth', () => ({ requireAdmin: mocks.requireAdmin }))
vi.mock('@/lib/admin/i18n-server', () => ({ getAdminI18n: () => ({ t: (key: string) => key, locale: 'en-US' }) }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/lib/email', () => ({}))

const id = '11111111-1111-4111-8111-111111111111'
const params = Promise.resolve({ id })
const submit = (form: FormData) => runAdminFormAction({ status: 'idle', message: '' }, form)

function fields(amount: string, currency: string) {
  const form = new FormData()
  form.set('_admin_action', 'save_event_budget')
  form.set('event_id', id)
  form.set('amount_minor', amount)
  form.set('currency', currency)
  return form
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAdmin.mockResolvedValue({ user: { id: 'admin' }, service: { from: mocks.from } })
  mocks.read.mockResolvedValue({ data: null, error: null })
  mocks.upsert.mockResolvedValue({ error: null })
  mocks.clear.mockResolvedValue({ error: null })
  mocks.from.mockImplementation((table: string) => {
    if (table === 'admin_audit_log') return { insert: mocks.audit }
    if (table === 'events') return { select: () => ({ eq: () => ({ maybeSingle: () => ({
      data: { id, title: 'Fixture', format: 'online', timezone: 'UTC', relationship: 'Independent' },
    }) }) }) }
    if (table !== 'event_budgets') throw new Error('Unexpected table')
    return {
      select: () => ({ eq: (key: string, value: string) => ({ maybeSingle: () => mocks.read(key, value) }) }),
      upsert: mocks.upsert, delete: () => ({ eq: mocks.clear }),
    }
  })
})

describe('private event planning', () => {
  it.each([null, 0, 100])('reads %s and saves the budget separately from the public event', async amount => {
    if (amount !== null) mocks.read.mockResolvedValue({ data: { amount_minor: amount, currency: 'USD' } })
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
    expect(mocks.upsert).toHaveBeenCalledWith({ event_id: id, amount_minor: amount ?? 100, currency: 'USD' }, { onConflict: 'event_id' })
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ entity_id: id, details: {} }))
    expect(mocks.revalidate.mock.calls).toEqual([[`/admin/gather/${id}`]])
  })

  it('clears only the specified event when both fields are explicitly blank', async () => {
    expect(await submit(fields(' ', ''))).toMatchObject({ status: 'success' })
    expect(mocks.clear).toHaveBeenCalledWith('event_id', id)
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  it.each([['0', ''], ['', 'USD'], ['-1', 'USD'], ['1.2', 'USD'], ['1e2', 'USD'],
    ['2147483648', 'USD'], ['100', 'U1D']])('rejects %s / %s before storage', async (amount, currency) => {
    expect(await submit(fields(amount, currency))).toMatchObject({ status: 'error' })
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('never treats missing or duplicated controls as a clear', async () => {
    const missing = fields('', '')
    missing.delete('currency')
    const duplicate = fields('', '')
    duplicate.append('amount_minor', '100')
    for (const form of [missing, duplicate]) expect((await submit(form)).status).toBe('error')
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('checks administrator access on both read and save', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Denied'))
    await expect(EditEventPage({ params })).rejects.toThrow('Denied')
    expect((await submit(fields('100', 'USD'))).status).toBe('error')
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('keeps the event editor usable without presenting a failed read as an empty budget', async () => {
    mocks.read.mockResolvedValue({ error: { message: 'private error' }, data: null })
    render(<AdminI18nProvider language="en">{await EditEventPage({ params })}</AdminI18nProvider>)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load')
    expect(screen.queryByRole('button', { name: 'Save private budget' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Save event' })).toBeEnabled()
  })

  it('does not claim a failed write or echo database details', async () => {
    mocks.upsert.mockResolvedValue({ error: { message: 'private error' } })
    const result = await submit(fields('100', 'USD'))
    expect(result.status).toBe('error')
    expect(result.message).not.toContain('private error')
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})
