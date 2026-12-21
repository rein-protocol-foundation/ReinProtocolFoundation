// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/community/weekly-recipients/route'

const { authorize, from, eq, is, not } = vi.hoisted(() => ({
  authorize: vi.fn(), from: vi.fn(), eq: vi.fn(), is: vi.fn(), not: vi.fn(),
}))
vi.mock('@/lib/agent/service-callers', () => ({ authenticateCaller: authorize }))
vi.mock('@/lib/supabase/secret', () => ({ requireSecretClient: () => ({ from }) }))
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

it('checks Slack caller scope before listing only consented participants', async () => {
  const submit = (extra = {}) => POST(new Request('https://example.org/', { method: 'POST',
    body: JSON.stringify({ workspace: 'TTEST', channel: 'CTEST', offset: 0, ...extra }) }))
  vi.stubEnv('DATABASE_ENVIRONMENT', 'prod')
  authorize.mockResolvedValue({ ok: false })
  expect((await submit()).status).toBe(403)
  expect(authorize).toHaveBeenCalledWith(expect.anything(), {
    scope: 'weekly.recipients', platform: 'slack', workspaceId: 'TTEST', channelId: 'CTEST',
  })
  expect((await submit({ email: 'x@example.org' })).status).toBe(400)
  expect(from).not.toHaveBeenCalled()
  authorize.mockResolvedValue({ ok: true })
  const select = vi.fn().mockReturnThis()
  const chain = { select, eq, is, not, order: vi.fn().mockReturnThis(), range: async () => ({ data: [], count: 0 }) }
  from.mockReturnValue(chain)
  for (const f of [eq, is, not]) f.mockReturnValue(chain)
  const res = await submit()
  expect(await res.json()).toEqual({ rows: [], total: 0 })
  expect(select).toHaveBeenCalledWith('id,email', { count: 'exact' })
  expect(eq).toHaveBeenCalledWith('subscription_status', 'subscribed')
  expect(is).toHaveBeenCalledWith('unsubscribed_at', null)
  expect(not).toHaveBeenCalledWith('communications_consent_at', 'is', null)
  expect(res.headers.get('cache-control')).toContain('no-store')
})
