// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { unsubscribeToken, withUnsubscribe } from '@/lib/unsubscribe'
import { GET, POST } from '@/app/api/community/unsubscribe/route'
import { participantConfirmationTemplate } from '@/lib/email-templates'
import { supabaseAuthEmailTemplates } from '@/lib/supabase-auth-email'

const { from, update, eq } = vi.hoisted(() => ({ from: vi.fn(), update: vi.fn(), eq: vi.fn() }))
vi.mock('@/lib/supabase/secret', () => ({ requireSecretClient: () => ({ from }) }))
beforeEach(() => {
  vi.stubEnv('COMMUNITY_UNSUBSCRIBE_KEY', '12'.repeat(32))
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://www.rein-protocol.org')
  vi.stubEnv('DATABASE_ENVIRONMENT', 'prod')
  from.mockReturnValue({ update })
  update.mockReturnValue({ eq })
  eq.mockReturnValue({ eq, error: null })
})
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })
const url = () => 'https://www.rein-protocol.org/api/community/unsubscribe?t=' + unsubscribeToken('TEST@example.org')
const submit = (path: string, body = 'List-Unsubscribe=One-Click') => POST(new Request(path, {
  method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' },
}))

it('never changes preferences on GET, tampering or unrecognized POST', async () => {
  const path = url()
  expect(GET(new Request(path)).status).toBe(200)
  expect((await submit(path + 'x')).status).toBe(400)
  expect((await submit(path, 'garbage')).status).toBe(400)
  vi.stubEnv('DATABASE_ENVIRONMENT', 'dev')
  expect((await submit(path)).status).toBe(400)
  expect(from).not.toHaveBeenCalled()
})
it('updates only active subscriptions for the authenticated address, without deleting the member', async () => {
  const path = url()
  expect(await (await submit(path)).text()).toBe('')
  expect(await (await submit(path, 'confirm=yes')).text()).toMatch(/unsubscribed/)
  expect(from).toHaveBeenCalledWith('community_participants')
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ subscription_status: 'unsubscribed' }))
  expect(eq).toHaveBeenCalledWith('email', 'test@example.org')
  expect(eq).toHaveBeenCalledWith('subscription_status', 'subscribed')
  eq.mockReturnValue({ eq, error: {} })
  expect((await submit(path)).status).toBe(503)
})
it('keeps addresses private and offers a fallback for static and security messages', () => {
  const html = withUnsubscribe(participantConfirmationTemplate(), 'test@example.org')
  expect(html).toContain('/api/community/unsubscribe?t=')
  expect(html).not.toContain('test@example.org')
  for (const template of supabaseAuthEmailTemplates) expect(template.html).toContain('subject=Unsubscribe')
  vi.stubEnv('COMMUNITY_UNSUBSCRIBE_KEY', '')
  expect(withUnsubscribe(participantConfirmationTemplate(), 'test@example.org')).toContain('subject=Unsubscribe')
})

it('accepts a synthetic v1 link produced by the Nori sender', async () => {
  const token = 'sSNQcQBSR58SN4V5sWdvy3UMenTTtUGKspJ-3o_1Ddjkwhx_XBWzy-eLVO9vFFNjKEbd'
  expect((await submit('https://www.rein-protocol.org/api/community/unsubscribe?t=' + token)).status).toBe(200)
  expect(eq).toHaveBeenCalledWith('email', 'fixture@example.invalid')
})

it('returns only blinded historical opt-outs to an authenticated sender and fails closed on provider errors', async () => {
  const { POST: list } = await import('@/app/api/community/email-exclusions/route')
  const { createHmac } = await import('node:crypto')
  const mac = (value: string) => createHmac('sha256', Buffer.from('12'.repeat(32), 'hex')).update(value).digest('hex')
  const stamp = String(Date.now())
  const request = new Request('https://example.org/', { method: 'POST', headers: {
    'X-Review-Time': stamp, Authorization: 'Bearer ' + mac('exclusions-v1:' + stamp),
  } })
  vi.stubEnv('RESEND_API_KEY', 'fake')
  expect((await list(new Request('https://example.org/'))).status).toBe(403)
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: 'next', email: 'other@example.org', unsubscribed: false }], has_more: true }))
    .mockResolvedValueOnce(Response.json({ data: [{ email: 'TEST@example.org', unsubscribed: true }], has_more: false }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  vi.stubGlobal('fetch', fetcher)
  try {
    expect(await (await list(request)).json()).toEqual({ stamp, excluded: [mac('address-v1:' + stamp + ':test@example.org')] })
    expect((await list(request)).status).toBe(503)
  } finally { vi.unstubAllGlobals() }
})

it('limits server-side key derivation to production and separates the application secret', async () => {
  const { unsubscribeKey } = await import('@/lib/unsubscribe')
  vi.stubEnv('COMMUNITY_UNSUBSCRIBE_KEY', '')
  vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_synthetic_test_only')
  expect(unsubscribeKey()).toMatch(/^[a-f0-9]{64}$/)
  expect(GET(new Request(url())).status).toBe(200)
  vi.stubEnv('DATABASE_ENVIRONMENT', 'dev')
  expect(unsubscribeKey()).toBe('')
})

it('offers a clickable demonstration without changing a real subscription', async () => {
  const sample = 'https://www.rein-protocol.org/api/community/unsubscribe?preview=1'
  expect(await GET(new Request(sample)).text()).toContain('Preview only')
  expect(await (await submit(sample, 'confirm=yes')).text()).toContain('No subscription was changed')
  expect((await submit(url() + '&preview=1')).status).toBe(400)
  expect((await submit(sample)).status).toBe(400)
  expect(from).not.toHaveBeenCalled()
})
