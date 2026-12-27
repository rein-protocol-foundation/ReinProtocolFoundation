// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/agent/events-review/route'
import { hashValue } from '@/lib/agent/credentials'

const { rpc, caller } = vi.hoisted(() => ({ rpc: vi.fn(), caller: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/secret', () => ({
  requireSecretClient: () => ({ rpc }),
  getSecretClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: caller }) }) }) }),
}))

const event = {
  purpose: 'Meet', audience: 'Members', registration: 'RSVP', agenda: 'Talk', deliverables: 'Notes',
  riskPlan: 'Moderator', format: 'online', startAt: '2054-03-21T16:00:00Z', timeZone: 'America/Los_Angeles',
  durationMinutes: 60, expectedAttendance: 10, capacity: 20, routineExchange: true, participantFeeMinor: 0,
  reimbursementExpected: false, contractualCommitments: false, noHiddenCosts: true, sensitiveRisk: false,
  externalEndorsement: false, otherExceptions: false,
}
const id = '30000000-0000-4000-8000-000000000001'
const confirmationId = '40000000-0000-4000-8000-000000000001'
const base = {
  ok: true, proposalId: id, roundId: '20000000-0000-4000-8000-000000000001', version: 1,
  reviewRoute: 'fast_review', approved: false, authorizesSpending: false,
}
const prepared = { ...base, status: 'prepared', confirmationId, expiresAt: '2054-03-16T12:16:00.000Z' }
const pending = { ...base, status: 'pending', receiptId: '50000000-0000-4000-8000-000000000001' }
function document(changes = {}, requestedMinor = 0) {
  const reviewRoute = requestedMinor ? 'board_review' : 'fast_review'
  const eventMaterials = { ...event, ...changes }
  return { id, voteType: 'fixture_events', title: 'Synthetic event', requestedMinor, currency: 'USD',
    summary: JSON.stringify({ reviewOnly: reviewRoute, summary: null, event: eventMaterials }),
    eventMaterials, reviewRoute, opensAt: '2054-03-16T12:00:00Z', closesAt: '2054-03-17T17:00:00Z' }
}
const machine = {
  caller_id: 'worker', label: 'fixture', credential_hash: hashValue('credential'),
  platform_allowlist: [{ platform: 'slack', workspace_id: 'T1' }], channel_allowlist: ['C1'],
  scopes: ['governance.propose', 'governance.read'], status: 'enabled',
}
function send(action: string, input: object, patch = {}) {
  return POST(new Request('https://example.invalid/api/agent/events-review', {
    method: 'POST', body: JSON.stringify({ action, input, proof: { assertion: 'proof' }, ...patch }),
    headers: { 'X-Rein-Caller-Id': 'worker', Authorization: 'Bearer credential', 'content-type': 'application/json' },
  }))
}
beforeEach(() => {
  vi.stubEnv('FOUNDATION_EVENTS_REVIEW_ENABLED', 'true')
  caller.mockResolvedValue({ data: machine })
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

it('defaults off and separates proposing from status lookup', async () => {
  vi.stubEnv('FOUNDATION_EVENTS_REVIEW_ENABLED', undefined)
  expect((await send('prepare', document())).status).toBe(403)
  expect(caller).not.toHaveBeenCalled()
  vi.stubEnv('FOUNDATION_EVENTS_REVIEW_ENABLED', 'true')
  caller.mockResolvedValueOnce({ data: { ...machine, scopes: ['governance.read'] } })
  expect((await send('prepare', document())).status).toBe(403)
  caller.mockResolvedValueOnce({ data: { ...machine, scopes: ['governance.propose'] } })
  expect((await send('status', { id })).status).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})

it('preserves the confirmed document and uses only hashes for credentials', async () => {
  rpc.mockResolvedValueOnce({ data: prepared }).mockResolvedValueOnce({ data: pending })
    .mockResolvedValueOnce({ data: { ...pending, approved: true, status: 'approved' } })
  const result = await send('prepare', document())
  expect(result.headers.get('cache-control')).toBe('private, no-store')
  expect(await result.json()).toEqual(prepared)
  expect(rpc).toHaveBeenCalledWith('events_review', {
    p_caller: 'worker', p_action: 'prepare', p_assertion: hashValue('proof'), p_digest: hashValue('credential'),
    p_input: document(),
  })
  expect(await (await send('submit', { ...document(), confirmationId })).json()).toEqual(pending)
  expect(await (await send('status', { id })).json()).toMatchObject({ approved: true, authorizesSpending: false })
})

it('requires independent structured facts, explicit money and the exact document', async () => {
  for (const input of [
    { ...document(), approved: true }, { ...document(), reviewRoute: 'owner_review' },
    { ...document(), summary: '{}' }, { ...document(), requestedMinor: null }, { ...document(), currency: 'usd' },
    { ...document(), eventMaterials: { ...event, capacity: 21 } }, document({ capacity: 9 }),
    document({ timeZone: 'missing/zone' }), document({ startAt: '2054-02-30T12:00:00Z' }),
    document({ reimbursementExpected: true }), document({ contractualCommitments: true }),
    document({ noHiddenCosts: false }), document({ format: 'hybrid' }), document({ approved: true }),
    document({}, 1), document({ budgetItems: 'Fee' }, 1),
  ]) expect((await send('prepare', input)).status).toBe(400)
  expect((await send('submit', document())).status).toBe(400)
  expect((await send('status', { id, contactId: id })).status).toBe(400)
  expect((await send('approve', { id })).status).toBe(400)
  expect(rpc).not.toHaveBeenCalled()
  rpc.mockResolvedValueOnce({ data: { ...prepared, reviewRoute: 'board_review' } })
  expect((await send('prepare', document({ budgetItems: 'Fee', estimateBasis: 'Quote' }, 1))).status).toBe(200)
})

it('fails closed on mismatches and never discloses rows, errors, spending authority or votes', async () => {
  for (const data of [null, { ...pending, reviewer: id }, { ...pending, authorizesSpending: true },
    { ...pending, status: 'approved' }, { ...pending, status: 'selected' },
    { ...pending, reviewRoute: 'board_review', approved: true, status: 'approved' },
    { ...pending, proposalId: confirmationId }, { ...pending, version: 2 }]) {
    rpc.mockResolvedValueOnce({ data })
    expect((await send('status', { id })).status).toBe(403)
  }
  for (const reason of ['review_paused', 'board_recheck_required']) {
    rpc.mockResolvedValueOnce({ data: { ok: false, reason } })
    const response = await send('prepare', document())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ ok: false, reason })
  }
  rpc.mockResolvedValueOnce({ error: { message: 'internal' } })
  expect(await (await send('status', { id })).text()).toBe('')
})
