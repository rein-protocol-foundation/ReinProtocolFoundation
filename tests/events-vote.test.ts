// @vitest-environment node
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/agent/events-vote/route'
import { hashServiceCredential } from '@/lib/agent/credentials'

const { rpc, caller } = vi.hoisted(() => ({ rpc: vi.fn(), caller: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/secret', () => ({
  requireSecretClient: () => ({ rpc }),
  getSecretClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: caller }) }) }) }),
}))

const round = '20000000-0000-4000-8000-000000000001'
const candidate = '30000000-0000-4000-8000-000000000001'
const machine = {
  caller_id: 'worker', label: 'fixture', credential_hash: hashServiceCredential('credential'),
  platform_allowlist: [{ platform: 'slack', workspace_id: 'T1' }], channel_allowlist: ['D1'],
  scopes: ['events.vote'], status: 'enabled',
}
function send(command: string, patch = {}, key = 'fixture', credential = 'credential') {
  const now = Math.floor(Date.now() / 1000)
  const body = JSON.stringify({
    type: 'event_callback', team_id: 'T1', event_id: 'Ev1',
    event: { type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', ts: now + '.000000',
      text: 'events ' + round + ' ' + command, ...patch },
  })
  const signature = createHmac('sha256', key).update('v0:' + now + ':' + body).digest('hex')
  return POST(new Request('https://example.invalid/api/agent/events-vote', {
    method: 'POST', body, headers: {
      'X-Rein-Caller-Id': 'worker', Authorization: 'Bearer ' + credential,
      'X-Slack-Signature': 'v0=' + signature, 'X-Slack-Request-Timestamp': String(now),
    },
  }))
}

beforeEach(() => {
  vi.stubEnv('FOUNDATION_EVENTS_VOTE_ENABLED', 'true')
  vi.stubEnv('REIN_SLACK_SIGNING_SECRET', 'fixture')
  caller.mockResolvedValue({ data: machine })
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

it('requires deliberate activation, a signed event and a restricted machine caller', async () => {
  vi.stubEnv('FOUNDATION_EVENTS_VOTE_ENABLED', undefined)
  expect((await send('abstain')).status).toBe(403)
  vi.stubEnv('FOUNDATION_EVENTS_VOTE_ENABLED', 'true')
  expect((await send('abstain', {}, 'wrong')).status).toBe(403)
  expect(caller).not.toHaveBeenCalled()
  expect((await send('abstain', {}, 'fixture', 'wrong')).status).toBe(403)
  for (const scopes of [['governance.read'], ['events.vote', 'governance.read']]) {
    caller.mockResolvedValue({ data: { ...machine, scopes } })
    expect((await send('summary')).status).toBe(403)
  }
  expect(rpc).not.toHaveBeenCalled()
})

it.each([{ channel: 'C1' }, { channel_type: 'mpim' }, { subtype: 'message_changed' },
  { hidden: true }, { bot_id: 'B1' }, { edited: {} }, { thread_ts: '123' }])(
  'refuses shared, edited or bot inputs %j', async patch => {
    expect((await send('abstain', patch)).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
it.each(['approve', 'approve ' + candidate + ' ' + candidate, 'abstain ' + candidate,
  'open', 'reject', 'list_ballots', 'release', ''])('refuses %s before storage', async action => {
  expect((await send(action)).status).toBe(400)
  expect(rpc).not.toHaveBeenCalled()
})

it('returns the same private receipt for an approval and abstention and forwards only signed fields', async () => {
  rpc.mockResolvedValue({ data: { recorded: true } })
  for (const action of ['approve', 'abstain']) {
    const response = await send(action === 'approve' ? action + ' ' + candidate : action)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ recorded: true })
    expect(rpc).toHaveBeenLastCalledWith('events_vote', {
      p_caller: 'worker', p_digest: machine.credential_hash,
      p_input: { workspaceId: 'T1', userId: 'U1', roundId: round, channelId: 'D1', eventId: 'Ev1',
        timestamp: expect.any(String), action, ...(action === 'approve' ? { candidate } : {}) },
    })
  }
})

it('rejects over-broad projections and never exposes private records or backend errors', async () => {
  const decision = { outcome: 'no_winner', winner: null }
  const summary = { decision, counts: { [candidate]: 0 }, abstentions: 1 }
  rpc.mockResolvedValue({ data: summary })
  expect(await (await send('summary')).json()).toEqual(summary)
  expect((await send('result')).status).toBe(403)
  rpc.mockResolvedValue({ data: { decision } })
  expect(await (await send('result')).json()).toEqual({ decision })
  rpc.mockResolvedValue({ data: { ...summary, voter: 'secret' } })
  expect(await (await send('summary')).text()).toBe('')
  rpc.mockResolvedValue({ error: { message: 'secret' } })
  expect(await (await send('abstain')).text()).toBe('')
})
