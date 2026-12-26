import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import MaterialPanel from '@/app/admin/event-materials/panel'
import type { MaterialList } from '@/lib/admin/event-materials'

const mocks = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn() }))
vi.mock('@/app/admin/event-materials/actions', () => ({ actOnMaterial: mocks.action }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/app/admin/locale-actions', () => ({ setAdminLanguage: vi.fn() }))

const access: MaterialList = {
  grant: crypto.randomUUID(), lead: false, reviewer: true, title: 'Fixture',
  items: [{ id: crypto.randomUUID(), kind: 'venue_record', confirmedAt: '2026-12-26T09:00:00Z',
    acceptedAt: null, revoked: false, expired: false }],
}
beforeEach(() => { vi.resetAllMocks() })

it('requires a fresh preview and an explicit review before acceptance', async () => {
  mocks.action.mockResolvedValueOnce({ facts: 'test', permission: 'private', evidence: 'room tally' })
    .mockResolvedValueOnce(true)
  render(<MaterialPanel event="test" access={access} />)
  expect(screen.queryByText('Save privately')).toBeNull()
  expect(screen.queryByText('Accept for the pilot')).toBeNull()
  fireEvent.click(screen.getByText('Preview privately'))
  expect(await screen.findByText('room tally')).toBeVisible()
  fireEvent.click(screen.getByText('Accept for the pilot'))
  expect(mocks.action).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByText('Accept for the pilot'))
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1))
  expect(Object.fromEntries(mocks.action.mock.calls[1][0])).toMatchObject({
    id: access.items[0].id, grant: access.grant, action: 'accept', confirmed: 'on',
  })
  expect(screen.queryByText('room tally')).toBeNull()
})

it('does not render private previews for revoked or expired items', () => {
  render(<MaterialPanel event="test" access={{ ...access, items: [
    { ...access.items[0], revoked: true }, { ...access.items[0], id: crypto.randomUUID(), expired: true },
  ] }} />)
  expect(screen.queryByRole('button')).toBeNull()
})

it('lets a lead submit anonymous feedback without a photo and revoke one item', async () => {
  mocks.action.mockResolvedValue(true)
  render(<MaterialPanel event="test" access={{ ...access, reviewer: false, lead: true }} />)
  expect(screen.queryByText('Preview privately')).toBeNull()
  const form = screen.getByText('Save privately').closest('form')!
  expect(form.querySelector('input[type=file]')).toBeNull()
  for (const field of form.querySelectorAll('textarea')) fireEvent.change(field, { target: { value: 'test' } })
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByText('Save privately'))
  await screen.findByText('Saved privately.')
  expect(Object.fromEntries(mocks.action.mock.calls[0][0])).toMatchObject({
    action: 'submit', kind: 'anonymous_feedback', confirmed: 'on', evidence: 'test',
  })
  fireEvent.click(screen.getByText('Revoke access to this material'))
  await screen.findByText('Access revoked.')
  expect(mocks.action.mock.calls[1][0].get('id')).toBe(access.items[0].id)
})

it.each(['pagehide', 'visibilitychange'])('clears the displayed copy on %s', async name => {
  mocks.action.mockResolvedValue({ facts: 'fixture', evidence: 'private text', permission: 'review only' })
  render(<MaterialPanel event="test" access={access} />)
  fireEvent.click(screen.getByText('Preview privately'))
  await screen.findByText('private text')
  fireEvent(name === 'pagehide' ? window : document, new Event(name))
  expect(screen.queryByText('private text')).toBeNull()
})

it('drops a late response after navigation', async () => {
  mocks.action.mockResolvedValue({ facts: 'fixture', evidence: 'late text', permission: 'review only' })
  render(<MaterialPanel event="test" access={access} />)
  await act(async () => {
    fireEvent.click(screen.getByText('Preview privately'))
    fireEvent(window, new Event('pagehide'))
  })
  expect(screen.queryByText('late text')).toBeNull()
})

it.each(['denied', 'timeout'])('hides the material when the next access check is %s', async reason => {
  vi.useFakeTimers()
  try {
    mocks.action.mockResolvedValueOnce({ facts: 'test', permission: 'fixture', evidence: 'private' })
      .mockImplementationOnce(() => reason === 'denied' ? Promise.resolve(false) : new Promise(() => {}))
    render(<MaterialPanel event="test" access={access} />)
    await act(async () => { fireEvent.click(screen.getByText('Preview privately')) })
    expect(screen.getByText('private')).toBeVisible()
    await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    expect(mocks.action.mock.calls[1][0].get('action')).toBe('check')
    expect(screen.queryByText('private')).toBeNull()
  } finally { vi.useRealTimers() }
})
