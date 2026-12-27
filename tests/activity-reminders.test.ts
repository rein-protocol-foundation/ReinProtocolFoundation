// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { POST } from '@/app/api/agent/activity-reminders/[operation]/route'
import { hashServiceCredential } from '@/lib/agent/credentials'

const { rpc, caller } = vi.hoisted(() => ({ rpc: vi.fn(), caller: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/secret', () => ({
  requireSecretClient: () => ({ rpc }),
  getSecretClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: caller }) }) }) }),
}))

const scope = { workspaceId: 'team', pilotId: 'pilot', activityId: '20000000-0000-4000-8000-000000000001' }
const startsAt = '2030-01-11T02:00:00.000Z'
const dueAt = Date.parse(startsAt) - 86400000
const hash = (...items: unknown[]) => createHash('sha256').update(JSON.stringify(items)).digest('hex')
const deliveryKey = hash(hash(scope.workspaceId, scope.pilotId, scope.activityId), Date.parse(startsAt), 24)
const dispatch = { ...scope, leadId: 'U1', spaceId: 'space', hours: 24, dueAt, expiresAt: dueAt + 90000, deliveryKey, revision: 2 }
const credential = 'synthetic-token'
const machine = {
  caller_id: 'worker', label: 'fixture', credential_hash: hashServiceCredential(credential),
  platform_allowlist: [{ platform: 'slack', workspace_id: 'team' }], channel_allowlist: ['space'],
  scopes: ['activity.reminders'], status: 'enabled',
}
const submit = (operation: string, input: unknown, token = credential) =>
  POST(new Request('https://example.invalid/api/agent/activity-reminders/' + operation, {
    method: 'POST', body: JSON.stringify(input), headers: {
      'Content-Type': 'application/json', 'X-Rein-Caller-Id': 'worker', Authorization: 'Bearer ' + token,
    },
  }), { params: Promise.resolve({ operation }) })

beforeEach(() => {
  vi.stubEnv('FOUNDATION_ACTIVITY_REMINDERS_ENABLED', 'true')
  caller.mockResolvedValue({ data: machine })
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

it('is inert by default, even with a registered caller', async () => {
  vi.stubEnv('FOUNDATION_ACTIVITY_REMINDERS_ENABLED', undefined)
  expect((await submit('snapshot', scope)).status).toBe(403)
  expect(caller).not.toHaveBeenCalled()
  expect(rpc).not.toHaveBeenCalled()
})

it.each([{ status: 'revoked' }, { scopes: ['community.read'] }, { scopes: ['activity.reminders', 'governance.read'] },
  { platform_allowlist: [{ platform: 'slack', workspace_id: 'other' }] }, { channel_allowlist: [] }])(
  'denies invalid machine authority %j', async change => {
    caller.mockResolvedValue({ data: { ...machine, ...change } })
    expect((await submit('snapshot', scope)).status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
  })

it('rejects an absent or incorrect machine credential', async () => {
  expect((await submit('snapshot', scope, '')).status).toBe(401)
  expect((await submit('snapshot', scope, 'wrong')).status).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})

it.each([
  ['list', scope], ['snooze', scope], ['snapshot', { ...scope, proof: 'fake' }],
  ['snapshot', { ...scope, workspaceId: '*' }], ['snapshot', { ...scope, activityId: 'bad' }],
  ['dispatch', { ...dispatch, url: 'https://example.invalid' }], ['dispatch', { ...dispatch, hours: 1 }],
  ['dispatch', { ...dispatch, dueAt: 1.5 }], ['dispatch', { ...dispatch, revision: 0 }],
  ['dispatch', { ...dispatch, deliveryKey: deliveryKey.toUpperCase() }], ['receipt', dispatch],
] as const)('rejects invalid %s input before auth or storage', async (op, input) => {
  expect((await submit(op, input)).status).toBe(400)
  expect(caller).not.toHaveBeenCalled()
  expect(rpc).not.toHaveBeenCalled()
})

it('preserves the exact Nori scope, canonical delivery key and receipt without propagating credentials', async () => {
  expect(deliveryKey).toBe('8a78a5de524734e820e3151437f84d48488acde5fc688f5adb512651cd836bb6')
  const snapshot = { ...scope, ok: true, revision: 2, leadId: 'U1', acceptedLeadId: 'U1', spaceId: 'space',
    status: 'active', authorized: true, activeContributor: true, approved: true, startsAt, timeZone: 'America/Los_Angeles', snooze: null }
  const receipt = { ok: true, deliveryKey, receiptId: 'fixture', status: 'accepted' }
  for (const [op, body, data] of [['snapshot', scope, snapshot], ['dispatch', dispatch, receipt],
    ['receipt', { ...scope, deliveryKey }, receipt]] as const) {
    rpc.mockResolvedValue({ data })
    const res = await submit(op, body)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('no-store')
    expect(await res.json()).toEqual(data)
    expect(rpc).toHaveBeenLastCalledWith('activity_reminder', {
      p_action: op, p_caller: 'worker', p_digest: machine.credential_hash, p_input: body,
    })
  }
})

it('never exposes storage failures or fabricates acceptance after an ambiguous write', async () => {
  rpc.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ error: { message: 'private' } })
    .mockRejectedValueOnce(new Error('private'))
  for (const status of [403, 503, 503]) {
    const result = await submit('dispatch', dispatch)
    expect(result.status).toBe(status)
    expect(await result.text()).toBe('')
  }
})

const receiptId = '50000000-0000-4000-8000-000000000001'
const attemptId = '60000000-0000-4000-8000-000000000001'
const audience = { receiptId, botUserId: 'UBOT', spaceId: 'DTEST', leadId: 'U1' }
const claim = { ...dispatch, ...audience, peerId: 'U1', verifiedAt: dueAt }
const confirmation = { ...scope, ...audience, deliveryKey, attemptId, clientMsgId: attemptId, messageTs: '1894240801.123456' }
const sender = { ...machine, caller_id: 'sender', scopes: ['activity.delivery'], channel_allowlist: ['DTEST'] }

it('never promotes an intake caller or enables delivery implicitly', async () => {
  for (const [op, input] of [['claim', claim], ['confirm', confirmation]] as const) {
    vi.stubEnv('FOUNDATION_ACTIVITY_DELIVERY_ENABLED', undefined)
    expect((await submit(op, input)).status).toBe(403)
    vi.stubEnv('FOUNDATION_ACTIVITY_DELIVERY_ENABLED', 'true')
    expect((await submit(op, input)).status).toBe(403)
  }
  caller.mockResolvedValue({ data: sender })
  expect((await submit('dispatch', dispatch)).status).toBe(403)
  vi.stubEnv('FOUNDATION_ACTIVITY_REMINDERS_ENABLED', 'false')
  expect((await submit('claim', claim)).status).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})

it.each([
  ['claim', { ...claim, peerId: 'U2' }], ['claim', { ...claim, botUserId: 'U1' }],
  ['claim', { ...claim, spaceId: 'COTHER' }], ['claim', { ...claim, verifiedAt: null }],
  ['claim', { ...claim, text: 'arbitrary' }], ['confirm', { ...confirmation, clientMsgId: receiptId }],
  ['confirm', { ...confirmation, messageTs: '1.123456' }], ['confirm', { ...confirmation, messageTs: null }],
  ['confirm', { ...confirmation, status: 'delivered' }],
] as const)('rejects malformed %s evidence', async (op, input) => {
  vi.stubEnv('FOUNDATION_ACTIVITY_DELIVERY_ENABLED', 'true')
  caller.mockResolvedValue({ data: sender })
  expect((await submit(op, input)).status).toBe(400)
  expect(rpc).not.toHaveBeenCalled()
})

it('uses the sender RPC only and refuses ambiguous claims without retry', async () => {
  vi.stubEnv('FOUNDATION_ACTIVITY_DELIVERY_ENABLED', 'true')
  caller.mockResolvedValue({ data: sender })
  const permit = { ok: true, deliveryKey, receiptId, attemptId, notAfter: dueAt + 3000 }
  const delivered = { ok: true, deliveryKey, receiptId, status: 'delivered' }
  rpc.mockResolvedValueOnce({ data: permit }).mockResolvedValueOnce({ data: delivered }).mockRejectedValueOnce(new Error('private'))
  for (const [op, input, output] of [['claim', claim, permit], ['confirm', confirmation, delivered]] as const) {
    const response = await submit(op, input)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(output)
    expect(rpc).toHaveBeenLastCalledWith('activity_delivery', {
      p_action: op, p_input: input, p_caller: 'sender', p_digest: machine.credential_hash,
    })
  }
  const ambiguous = await submit('claim', claim)
  expect(ambiguous.status).toBe(503)
  expect(await ambiguous.text()).toBe('')
  expect(rpc).toHaveBeenCalledTimes(3)
})
