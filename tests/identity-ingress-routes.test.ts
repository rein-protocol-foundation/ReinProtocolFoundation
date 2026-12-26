import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Route-level tests for the identity, ingress and service-caller HTTP surface.
 *
 * Every database read, RPC, platform signature check and outbound effect is
 * mocked: these tests never reach Supabase, Slack, Discord or the network, and
 * they never send mail. The `server-only` libs are mocked wholesale because that
 * package is only resolved by the Next.js bundler.
 */

vi.mock('@/lib/identity/self-profile', () => ({ readLinkedSelfProfile: vi.fn().mockResolvedValue(null) }))
import { readLinkedSelfProfile } from '@/lib/identity/self-profile'

const db = vi.hoisted(() => ({
  row: null as unknown,
  selectError: null as unknown,
  rpcResult: null as unknown,
  rpcError: null as unknown,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
}))

vi.mock('@/lib/supabase/secret', () => {
  const builder = () => {
    const chain: Record<string, unknown> = {}
    chain.select = () => chain
    chain.eq = () => chain
    chain.maybeSingle = () => Promise.resolve({ data: db.row, error: db.selectError })
    chain.insert = () => Promise.resolve({ data: null, error: null })
    chain.update = () => chain
    return chain
  }
  return {
    getSecretClient: () => ({
      from: () => builder(),
      rpc: (name: string, args: Record<string, unknown>) => {
        db.rpcCalls.push({ name, args })
        return Promise.resolve({ data: db.rpcResult, error: db.rpcError })
      },
    }),
    requireSecretClient: () => {
      throw new Error('not configured')
    },
  }
})

vi.mock('@/lib/agent/service-callers', () => ({
  authenticateCaller: vi.fn(),
  touchCaller: vi.fn(),
  readCallerHeaders: vi.fn(),
  registerServiceCaller: vi.fn(),
  setServiceCallerStatus: vi.fn(),
}))

vi.mock('@/lib/agent/assertions', () => ({
  validateIngressAssertion: vi.fn(),
  mintIngressAssertion: vi.fn(),
  verifySlackSignature: vi.fn(),
  verifyDiscordSignature: vi.fn(),
  ASSERTION_TTL_MS: 300_000,
  INGRESS_SKEW_SECONDS: 300,
}))

vi.mock('@/lib/identity/linking', () => ({
  resolvePlatformIdentity: vi.fn(),
  issueLinkSession: vi.fn(),
  lookupLinkSession: vi.fn(),
  completePlatformLink: vi.fn(),
  revokePlatformLink: vi.fn(),
  BINDING_VALIDITY: '10 years',
  BINDING_CODE_TTL_MS: 600_000,
}))

vi.mock('@/lib/admin/auth', () => ({ requireAdmin: vi.fn(), isAllowedAdminEmail: vi.fn().mockResolvedValue(false) }))

import { refuse } from '@/lib/agent/contracts'
import { hashValue } from '@/lib/agent/credentials'
import {
  authenticateCaller,
  registerServiceCaller,
  setServiceCallerStatus,
  touchCaller,
} from '@/lib/agent/service-callers'
import {
  mintIngressAssertion,
  validateIngressAssertion,
  verifyDiscordSignature,
  verifySlackSignature,
} from '@/lib/agent/assertions'
import {
  issueLinkSession,
  lookupLinkSession,
  resolvePlatformIdentity,
  revokePlatformLink,
} from '@/lib/identity/linking'
import { requireAdmin, isAllowedAdminEmail } from '@/lib/admin/auth'

import { POST as resolvePost } from '@/app/api/identity/resolve/route'
import { POST as linkStartPost } from '@/app/api/identity/link/start/route'
import { POST as linkStatusPost } from '@/app/api/identity/link/status/route'
import { POST as linkCompletePost } from '@/app/api/identity/link/complete/route'
import { POST as provisionPost } from '@/app/api/admin/service-callers/route'
import { POST as callerStatusPost } from '@/app/api/admin/service-callers/status/route'
import { POST as revokePost } from '@/app/api/admin/identity/revoke/route'
import { POST as relayPost } from '@/app/api/ingress/relay/route'
import { POST as slackPost } from '@/app/api/ingress/slack/events/route'
import { POST as discordPost } from '@/app/api/ingress/discord/interactions/route'

const proof = { kind: 'assertion', assertion: 'ria_test' }
const credentialHeaders = {
  'x-rein-caller-id': 'rein-caller-1',
  authorization: 'Bearer rs_test_value',
}

const baseAssertion = {
  callerId: 'rein-caller-1',
  platform: 'slack',
  workspaceId: 'T1',
  platformUserId: 'U1',
  channelId: 'C1',
  eventId: 'E1',
}

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

function rawRequest(url: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
}

const adminResult = {
  user: { id: 'admin-1', email: 'admin@example.org' },
  service: {},
} as unknown as Awaited<ReturnType<typeof requireAdmin>>

/** Service-caller rows returned by the mocked credential-free lookup. */
const slackCallerRow = {
  caller_id: 'rein-slack-webhook',
  label: 'Slack HTTP webhook',
  scopes: ['ingress.relay'],
  platform_allowlist: [{ platform: 'slack', workspace_id: 'T1' }],
  channel_allowlist: ['C1'],
  status: 'enabled',
}

const discordCallerRow = {
  caller_id: 'rein-discord-webhook',
  label: 'Discord HTTP webhook',
  scopes: ['ingress.relay'],
  platform_allowlist: [{ platform: 'discord', workspace_id: 'G1' }],
  channel_allowlist: ['C1'],
  status: 'enabled',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readLinkedSelfProfile).mockResolvedValue(null)
  vi.mocked(isAllowedAdminEmail).mockResolvedValue(false)
  db.row = null
  db.selectError = null
  db.rpcResult = null
  db.rpcError = null
  db.rpcCalls = []
  process.env.REIN_SLACK_SIGNING_SECRET = 'slack-test-secret'
  process.env.REIN_DISCORD_PUBLIC_KEY = 'a'.repeat(64)
  process.env.REIN_SLACK_HTTP_CALLER_ID = 'rein-slack-webhook'
  process.env.REIN_DISCORD_HTTP_CALLER_ID = 'rein-discord-webhook'

  vi.mocked(authenticateCaller).mockResolvedValue({
    ok: true,
    caller: {
      callerId: 'rein-caller-1',
      label: 'Test caller',
      scopes: [],
      platformAllowlist: [
        { platform: 'slack', workspace_id: 'T1' },
        { platform: 'discord', workspace_id: 'G1' },
      ],
      channelAllowlist: ['C1'],
    },
  })
  vi.mocked(touchCaller).mockResolvedValue(undefined)
  vi.mocked(validateIngressAssertion).mockResolvedValue({ ok: true, assertion: { ...baseAssertion } })
  vi.mocked(requireAdmin).mockResolvedValue(adminResult)
})

afterEach(() => {
  delete process.env.REIN_SLACK_SIGNING_SECRET
  delete process.env.REIN_DISCORD_PUBLIC_KEY
  delete process.env.REIN_SLACK_HTTP_CALLER_ID
  delete process.env.REIN_DISCORD_HTTP_CALLER_ID
})

describe('POST /api/identity/resolve', () => {
  const url = 'https://example.test/api/identity/resolve'

  it('refuses a malformed body', async () => {
    const response = await resolvePost(jsonRequest(url, {}, credentialHeaders))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'invalid_request' })
  })

  it('refuses a body that carries a credential instead of an assertion proof', async () => {
    const response = await resolvePost(
      jsonRequest(url, { proof: { kind: 'caller', credential: 'rs_x' } }, credentialHeaders),
    )
    expect(response.status).toBe(400)
  })

  it('refuses a request with no machine credential', async () => {
    vi.mocked(authenticateCaller).mockResolvedValue(refuse('bad_credential', 401))
    const response = await resolvePost(jsonRequest(url, { proof }))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'bad_credential' })
  })

  it('refuses an assertion minted for another caller', async () => {
    vi.mocked(validateIngressAssertion).mockResolvedValue({
      ok: true,
      assertion: { ...baseAssertion, callerId: 'someone-else' },
    })
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'caller_unknown' })
  })

  it('refuses a workspace outside the caller allowlist', async () => {
    vi.mocked(validateIngressAssertion).mockResolvedValue({
      ok: true,
      assertion: { ...baseAssertion, workspaceId: 'T-NOT-ALLOWED' },
    })
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'platform_not_allowed' })
  })

  it('surfaces an unknown proof as a refusal', async () => {
    vi.mocked(validateIngressAssertion).mockResolvedValue(refuse('proof_unknown', 401))
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'proof_unknown' })
  })

  it('returns the freshly resolved canonical contact', async () => {
    vi.mocked(resolvePlatformIdentity).mockResolvedValue({
      status: 'resolved',
      contactId: 'contact-1',
      isActiveContributor: true,
      isDirector: false,
    })
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    await expect(response.json()).resolves.toEqual({
      ok: true,
      status: 'resolved',
      contact_id: 'contact-1',
      is_active_contributor: true,
      is_director: false,
      profile: null,
      is_administrator: false,
    })
  })

  it('reports an unlinked tuple without inventing a contact', async () => {
    vi.mocked(resolvePlatformIdentity).mockResolvedValue({
      status: 'identity_not_linked',
      contactId: null,
      isActiveContributor: false,
      isDirector: false,
    })
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    const body = (await response.json()) as Record<string, unknown>
    expect(body.status).toBe('identity_not_linked')
    expect(body.contact_id).toBeNull()
    expect(body.profile).toBeNull()
    expect(readLinkedSelfProfile).not.toHaveBeenCalled()
    expect(body.is_administrator).toBe(false)
    expect(isAllowedAdminEmail).not.toHaveBeenCalled()
  })

  it('queries administrator authority only for the freshly resolved canonical email', async () => {
    vi.mocked(resolvePlatformIdentity).mockResolvedValue({ status: 'resolved', contactId: 'contact-1', isActiveContributor: false, isDirector: false })
    vi.mocked(readLinkedSelfProfile).mockResolvedValue({ name: 'Fixture', email: 'admin@example.invalid', joinedAt: null })
    vi.mocked(isAllowedAdminEmail).mockResolvedValue(true)
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(200)
    expect((await response.json()).is_administrator).toBe(true)
    expect(isAllowedAdminEmail).toHaveBeenCalledExactlyOnceWith('admin@example.invalid')
    // A subsequent revocation takes effect without relying on a cached profile role.
    vi.mocked(isAllowedAdminEmail).mockResolvedValue(false)
    const next = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect((await next.json()).is_administrator).toBe(false)
  })

  it('does not equate Director status or an ambiguous profile with administrator authority', async () => {
    vi.mocked(resolvePlatformIdentity).mockResolvedValue({ status: 'resolved', contactId: 'contact-1', isActiveContributor: true, isDirector: true })
    vi.mocked(readLinkedSelfProfile).mockResolvedValue({ name: 'admin@example.invalid', email: null, joinedAt: null })
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect((await response.json()).is_administrator).toBe(false)
    expect(isAllowedAdminEmail).not.toHaveBeenCalled()
  })

  it('refuses caller-supplied identity fields and fails closed on unavailable authorization', async () => {
    expect((await resolvePost(jsonRequest(url, { proof, email: 'admin@example.invalid', is_administrator: true }, credentialHeaders))).status).toBe(400)
    vi.mocked(resolvePlatformIdentity).mockResolvedValue({ status: 'resolved', contactId: 'contact-1', isActiveContributor: false, isDirector: false })
    vi.mocked(readLinkedSelfProfile).mockResolvedValue({ name: null, email: 'admin@example.invalid', joinedAt: null })
    vi.mocked(isAllowedAdminEmail).mockRejectedValue(new Error('PRIVATE_AUTH_CANARY'))
    const response = await resolvePost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('POST /api/identity/link/start', () => {
  const url = 'https://example.test/api/identity/link/start'

  it('opens a session and returns the website url', async () => {
    vi.mocked(issueLinkSession).mockResolvedValue({
      ok: true,
      session: { sessionToken: 'rls_abc', expiresAt: '2026-10-01T00:00:00.000Z' },
    })
    const response = await linkStartPost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      ok: true,
      session_id: 'rls_abc',
      expires_at: '2026-10-01T00:00:00.000Z',
    })
    expect(String(body.verification_url)).toContain('/community/link/rls_abc')
    expect(issueLinkSession).toHaveBeenCalledWith(
      { platform: 'slack', workspaceId: 'T1', platformUserId: 'U1', channelId: 'C1' },
      'rein-caller-1',
      hashValue(proof.assertion),
    )
  })

  it('maps missing configuration to not_configured', async () => {
    vi.mocked(issueLinkSession).mockResolvedValue({ ok: false, reason: 'not_configured' })
    const response = await linkStartPost(jsonRequest(url, { proof }, credentialHeaders))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'not_configured' })
  })
})

describe('POST /api/identity/link/status', () => {
  const url = 'https://example.test/api/identity/link/status'

  const session = {
    id: 'session-1',
    state: 'email_verified',
    platform: 'slack',
    workspaceId: 'T1',
    platformUserId: 'U1',
    channelId: 'C1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    contactId: 'contact-1',
  }

  it('refuses an unknown session', async () => {
    vi.mocked(lookupLinkSession).mockResolvedValue(null)
    const response = await linkStatusPost(jsonRequest(url, { session_id: 'rls_missing', proof }, credentialHeaders))
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'invalid_request' })
  })

  it('refuses a session that belongs to another platform tuple', async () => {
    vi.mocked(lookupLinkSession).mockResolvedValue({ ...session, platformUserId: 'U-OTHER' })
    const response = await linkStatusPost(jsonRequest(url, { session_id: 'rls_abc', proof }, credentialHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'binding_not_verified' })
  })

  it('reports an expired session', async () => {
    vi.mocked(lookupLinkSession).mockResolvedValue({
      ...session,
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    })
    const response = await linkStatusPost(jsonRequest(url, { session_id: 'rls_abc', proof }, credentialHeaders))
    expect(response.status).toBe(410)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'binding_expired' })
  })

  it('reports an in-flight session without leaking the binding code', async () => {
    vi.mocked(lookupLinkSession).mockResolvedValue(session)
    const response = await linkStatusPost(jsonRequest(url, { session_id: 'rls_abc', proof }, credentialHeaders))
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({ ok: true, state: 'email_verified', linked: false, contact_id: null })
    expect(JSON.stringify(body)).not.toMatch(/rein-|binding_code/)
  })

  it('reports registration_required without exposing a contact or binding code', async () => {
    vi.mocked(lookupLinkSession).mockResolvedValue({
      ...session,
      state: 'registration_required',
      contactId: null,
    })
    const response = await linkStatusPost(jsonRequest(url, { session_id: 'rls_abc', proof }, credentialHeaders))
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({ ok: true, state: 'registration_required', linked: false, contact_id: null })
    expect(JSON.stringify(body)).not.toMatch(/rein-|binding_code|email/i)
  })
})

describe('POST /api/identity/link/complete', () => {
  const url = 'https://example.test/api/identity/link/complete'

  const sessionId = 'rls_' + 'A'.repeat(43)
  const matched = { session_token_hash: hashValue(sessionId), platform: 'slack', platform_workspace_id: 'T1',
    platform_user_id: 'U1', state: 'awaiting_email' }
  it.each(['', '   ', null, 3, 'rls_short', sessionId + ' ', 'rls_' + '!'.repeat(43)])(
    'rejects malformed expected session %j without redeeming', async expected_session_id => {
      const response = await linkCompletePost(jsonRequest(url, { binding_code: 'rein-code', proof, expected_session_id }, credentialHeaders))
      expect(response.status).toBe(400)
      expect(db.rpcCalls).toHaveLength(0)
      expect(touchCaller).not.toHaveBeenCalled()
    })
  it('treats a mismatched session as an unknown code, without touching the session', async () => {
    db.row = matched
    const response = await linkCompletePost(jsonRequest(url, { binding_code: 'rein-code', proof,
      expected_session_id: 'rls_' + 'B'.repeat(42) + 'A' }, credentialHeaders))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ ok: false, reason: 'binding_code_invalid' })
    expect(db.rpcCalls).toHaveLength(0)
    expect(touchCaller).not.toHaveBeenCalled()
  })
  it('rechecks the environment after approval without sending its contents to the RPC', async () => {
    const email = 'protected@example.test'
    db.row = { ...matched, challenges: [{ email_hash: hashValue(email), outcome: 'pending', delivery_method: 'email_code' }] }
    db.rpcResult = [{ ok: false, reason: 'identity_revoked' }]
    const request = () => linkCompletePost(jsonRequest(url, { binding_code: 'rein-code', proof, expected_session_id: sessionId }, credentialHeaders))
    try {
      vi.stubEnv('ADMIN_EMAILS', '')
      await request()
      expect(db.rpcCalls[0].args.p_reviewed_email_hash).toBe(hashValue(email))
      vi.stubEnv('ADMIN_EMAILS', ' PROTECTED@example.test ')
      const response = await request()
      expect(await response.json()).toEqual({ ok: false, reason: 'identity_revoked' })
      expect(db.rpcCalls[1].args.p_reviewed_email_hash).toBeNull()
      expect(JSON.stringify(db.rpcCalls)).not.toContain(email)
      expect(JSON.stringify(db.rpcCalls)).not.toContain(sessionId)
    } finally { vi.unstubAllEnvs() }
  })
  it('accepts an exact session without changing normal non-recovery completion', async () => {
    db.row = matched
    db.rpcResult = [{ ok: true, reason: 'linked', platform: 'slack' }]
    const response = await linkCompletePost(jsonRequest(url, { binding_code: 'rein-code', proof, expected_session_id: sessionId }, credentialHeaders))
    expect(response.status).toBe(200)
    expect(db.rpcCalls[0].args.p_session_token_hash).toBe(hashValue(sessionId))
  })

  it('refuses an unknown binding code', async () => {
    db.row = null
    const response = await linkCompletePost(
      jsonRequest(url, { binding_code: 'rein-nope', proof }, credentialHeaders),
    )
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'binding_code_invalid' })
  })

  it('refuses a session whose tuple does not match the proof', async () => {
    db.row = {
      session_token_hash: 'hash-of-session',
      platform: 'slack',
      platform_workspace_id: 'T1',
      platform_user_id: 'U-OTHER',
      state: 'email_verified',
    }
    const response = await linkCompletePost(
      jsonRequest(url, { binding_code: 'rein-code', proof }, credentialHeaders),
    )
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'binding_not_verified' })
  })

  it('completes with the stored session hash, never the typed code', async () => {
    db.row = {
      session_token_hash: 'hash-of-session',
      platform: 'slack',
      platform_workspace_id: 'T1',
      platform_user_id: 'U1',
      state: 'email_verified',
    }
    db.rpcResult = [
      {
        ok: true,
        reason: 'linked',
        contact_id: 'contact-1',
        link_id: 'link-1',
        platform: 'slack',
        platform_workspace_id: 'T1',
        platform_user_id: 'U1',
      },
    ]
    const response = await linkCompletePost(
      jsonRequest(url, { binding_code: 'rein-code', proof }, credentialHeaders),
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      link_id: 'link-1',
      contact_id: 'contact-1',
      platform: 'slack',
      workspace_id: 'T1',
      platform_user_id: 'U1',
    })
    expect(db.rpcCalls).toHaveLength(1)
    const call = db.rpcCalls[0]
    expect(call.name).toBe('rein_complete_verified_link')
    expect(call.args.p_assertion_hash).toBe(hashValue(proof.assertion))
    expect(call.args.p_session_token_hash).toBe('hash-of-session')
    expect(call.args.p_binding_code_hash).toBe(hashValue('rein-code'))
    expect(call.args.p_actor_type).toBe('agent')
    expect(call.args.p_platform_user_id).toBe('U1')
  })

  it.each(['slack', 'discord'])('redeems an emailed code for %s while the session awaits email proof', async (platform) => {
    const workspaceId = platform === 'discord' ? 'G1' : 'T1'
    vi.mocked(validateIngressAssertion).mockResolvedValue({ ok: true, assertion: { ...baseAssertion, platform, workspaceId } })
    db.row = { session_token_hash: 'emailed-session', platform, platform_workspace_id: workspaceId,
      platform_user_id: 'U1', state: 'awaiting_email' }
    db.rpcResult = [{ ok: true, reason: 'linked', link_id: 'link-email', contact_id: 'contact-email',
      platform, platform_workspace_id: workspaceId, platform_user_id: 'U1' }]
    const response = await linkCompletePost(jsonRequest(url, { binding_code: 'rein-email', proof }, credentialHeaders))
    expect(response.status).toBe(200)
    expect(db.rpcCalls[0].args).toMatchObject({ p_platform: platform, p_workspace_id: workspaceId,
      p_platform_user_id: 'U1', p_session_token_hash: 'emailed-session', p_binding_code_hash: hashValue('rein-email') })
    const body = await response.json()
    expect(body.platform).toBe(platform)
    expect(JSON.stringify(body)).not.toContain('rein-email')
  })

  it.each([
    ['contact_not_registered', 403, 'binding_not_verified'],
    ['contact_ambiguous', 409, 'contact_conflict'],
    ['binding_expired', 410, 'binding_expired'],
    ['binding_already_completed', 409, 'invalid_request'],
  ])('maps email-code completion failure %s without private details', async (reason, status, publicReason) => {
    db.row = { session_token_hash: 'emailed-session', platform: 'slack', platform_workspace_id: 'T1',
      platform_user_id: 'U1', state: 'awaiting_email' }
    db.rpcResult = [{ ok: false, reason, email_masked: 'private@example.test', contact_id: 'private-contact' }]
    const response = await linkCompletePost(jsonRequest(url, { binding_code: 'rein-email', proof }, credentialHeaders))
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ ok: false, reason: publicReason })
  })

  it('maps a revoked tuple to identity_revoked', async () => {
    db.row = {
      session_token_hash: 'hash-of-session',
      platform: 'slack',
      platform_workspace_id: 'T1',
      platform_user_id: 'U1',
      state: 'email_verified',
    }
    db.rpcResult = [{ ok: false, reason: 'identity_revoked' }]
    const response = await linkCompletePost(
      jsonRequest(url, { binding_code: 'rein-code', proof }, credentialHeaders),
    )
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'identity_revoked' })
  })
})

describe('POST /api/admin/service-callers', () => {
  const url = 'https://example.test/api/admin/service-callers'

  const provisionBody = {
    caller_id: 'rein-agent-dev',
    label: 'Rein Agent development caller',
    scopes: ['governance.read', 'ingress.relay'],
    platform_allowlist: [{ platform: 'slack', workspace_id: 'T1' }],
    channel_allowlist: ['C1'],
  }

  it('refuses a caller that is not an administrator', async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error('redirect to login'))
    await expect(provisionPost(jsonRequest(url, provisionBody))).rejects.toThrow('redirect to login')
  })

  it('refuses an unknown scope', async () => {
    const response = await provisionPost(
      jsonRequest(url, { ...provisionBody, scopes: ['governance.read', 'root.everything'] }),
    )
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'invalid_request' })
  })

  it('refuses a malformed platform allowlist entry', async () => {
    const response = await provisionPost(
      jsonRequest(url, { ...provisionBody, platform_allowlist: [{ platform: 'slack' }] }),
    )
    expect(response.status).toBe(400)
  })

  it('issues a credential once and passes the admin as creator', async () => {
    vi.mocked(registerServiceCaller).mockResolvedValue({ ok: true, credential: 'rs_new_credential' })
    const response = await provisionPost(jsonRequest(url, provisionBody))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      caller_id: 'rein-agent-dev',
      credential: 'rs_new_credential',
    })
    expect(registerServiceCaller).toHaveBeenCalledWith(
      expect.objectContaining({ callerId: 'rein-agent-dev', createdBy: 'admin@example.org' }),
    )
  })

  it('maps a duplicate caller id to a conflict', async () => {
    vi.mocked(registerServiceCaller).mockResolvedValue(refuse('invalid_request', 409))
    const response = await provisionPost(jsonRequest(url, provisionBody))
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'invalid_request' })
  })
})

describe('POST /api/admin/service-callers/status', () => {
  const url = 'https://example.test/api/admin/service-callers/status'

  it('refuses an unknown caller', async () => {
    db.row = null
    const response = await callerStatusPost(jsonRequest(url, { caller_id: 'rein-missing', status: 'revoked' }))
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'invalid_request' })
  })

  it('refuses a status value outside the enum', async () => {
    const response = await callerStatusPost(jsonRequest(url, { caller_id: 'rein-agent-dev', status: 'disabled' }))
    expect(response.status).toBe(400)
  })

  it('updates the status of an existing caller', async () => {
    db.row = { caller_id: 'rein-agent-dev' }
    vi.mocked(setServiceCallerStatus).mockResolvedValue({ ok: true })
    const response = await callerStatusPost(jsonRequest(url, { caller_id: 'rein-agent-dev', status: 'revoked' }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      caller_id: 'rein-agent-dev',
      status: 'revoked',
    })
    expect(setServiceCallerStatus).toHaveBeenCalledWith('rein-agent-dev', 'revoked', 'admin@example.org')
  })
})

describe('POST /api/admin/identity/revoke', () => {
  const url = 'https://example.test/api/admin/identity/revoke'
  const linkId = '11111111-2222-3333-4444-555555555555'

  it('requires a reason', async () => {
    const response = await revokePost(jsonRequest(url, { link_id: linkId, reason: 'no' }))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'invalid_request' })
  })

  it('requires a well-formed link id', async () => {
    const response = await revokePost(jsonRequest(url, { link_id: 'not-a-uuid', reason: 'requested by owner' }))
    expect(response.status).toBe(400)
  })

  it('revokes a binding and reports the outcome', async () => {
    vi.mocked(revokePlatformLink).mockResolvedValue({ ok: true, reason: 'revoked', contactId: 'contact-1' })
    const response = await revokePost(jsonRequest(url, { link_id: linkId, reason: 'requested by owner' }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      link_id: linkId,
      reason: 'revoked',
      contact_id: 'contact-1',
    })
    expect(revokePlatformLink).toHaveBeenCalledWith({
      linkId,
      actor: 'admin@example.org',
      reason: 'requested by owner',
      actorType: 'admin',
    })
  })

  it('maps a missing link to 404', async () => {
    vi.mocked(revokePlatformLink).mockResolvedValue({ ok: false, reason: 'link_not_found' })
    const response = await revokePost(jsonRequest(url, { link_id: linkId, reason: 'requested by owner' }))
    expect(response.status).toBe(404)
  })
})

describe('POST /api/ingress/relay', () => {
  const url = 'https://example.test/api/ingress/relay'

  const body = {
    platform: 'slack',
    workspace_id: 'T1',
    platform_user_id: 'U1',
    channel_id: 'C1',
    event_id: 'E1',
    event_ts: String(Math.floor(Date.now() / 1000)),
  }

  it('refuses an event outside the replay window', async () => {
    const response = await relayPost(
      jsonRequest(url, { ...body, event_ts: '2000-01-01T00:00:00.000Z' }, credentialHeaders),
    )
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'invalid_request' })
  })

  it('refuses a workspace outside the caller allowlist', async () => {
    const response = await relayPost(
      jsonRequest(url, { ...body, workspace_id: 'T-NOT-ALLOWED' }, credentialHeaders),
    )
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'platform_not_allowed' })
  })

  it('refuses a caller without the ingress scope', async () => {
    vi.mocked(authenticateCaller).mockResolvedValue(refuse('scope_missing', 403))
    const response = await relayPost(jsonRequest(url, body, credentialHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'scope_missing' })
  })

  it('mints a short-lived relay assertion bound to the caller', async () => {
    vi.mocked(mintIngressAssertion).mockResolvedValue({
      ok: true,
      assertion: 'ria_relay',
      expiresAt: '2026-10-01T00:05:00.000Z',
    })
    const response = await relayPost(jsonRequest(url, body, credentialHeaders))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    await expect(response.json()).resolves.toEqual({
      ok: true,
      assertion: 'ria_relay',
      expires_at: '2026-10-01T00:05:00.000Z',
    })
    expect(mintIngressAssertion).toHaveBeenCalledWith(
      expect.objectContaining({
        callerId: 'rein-caller-1',
        platform: 'slack',
        workspaceId: 'T1',
        platformUserId: 'U1',
        channelId: 'C1',
        eventId: 'E1',
        eventAt: new Date(Number(body.event_ts) * 1000).toISOString(),
        source: 'relay',
      }),
    )
  })

  it('surfaces a repeated event as event_already_asserted', async () => {
    vi.mocked(mintIngressAssertion).mockResolvedValue(refuse('event_already_asserted', 409))
    const response = await relayPost(jsonRequest(url, body, credentialHeaders))
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'event_already_asserted' })
  })
})

describe('POST /api/ingress/slack/events', () => {
  const url = 'https://example.test/api/ingress/slack/events'
  const slackHeaders = { 'x-slack-request-timestamp': '1727472000', 'x-slack-signature': 'v0=deadbeef' }

  const eventBody = JSON.stringify({
    type: 'event_callback',
    team_id: 'T1',
    event_id: 'Ev1',
    event: { type: 'app_mention', user: 'U1', channel: 'C1', text: 'hello', event_ts: '1727471900.123456' },
  })

  it('refuses when no signing secret is configured', async () => {
    delete process.env.REIN_SLACK_SIGNING_SECRET
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'not_configured' })
  })

  it('refuses a delivery with a bad signature', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(false)
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'bad_credential' })
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })

  it('answers the url_verification handshake after the signature check', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    const response = await slackPost(
      rawRequest(url, JSON.stringify({ type: 'url_verification', challenge: 'challenge-token' }), slackHeaders),
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ challenge: 'challenge-token' })
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })

  it('refuses a direct Slack event when no enrolled caller is configured', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    delete process.env.REIN_SLACK_HTTP_CALLER_ID
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'not_configured' })
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })

  it('refuses a direct Slack event whose configured caller is unknown', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    db.row = null
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'caller_unknown' })
  })

  it('refuses a direct Slack event from a revoked caller', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    db.row = { ...slackCallerRow, status: 'revoked' }
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'caller_revoked' })
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })

  it('refuses a direct Slack event from a caller without the ingress scope', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    db.row = { ...slackCallerRow, scopes: ['governance.read'] }
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'scope_missing' })
  })

  it('refuses a direct Slack event whose channel is outside the allowlist', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    db.row = { ...slackCallerRow, channel_allowlist: ['C-SOMEWHERE-ELSE'] }
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'channel_not_allowed' })
  })

  it('accepts a direct Slack event with no service headers and answers the provider', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    db.row = slackCallerRow
    vi.mocked(mintIngressAssertion).mockResolvedValue({
      ok: true,
      assertion: 'ria_slack',
      expiresAt: '2026-10-01T00:05:00.000Z',
    })
    const response = await slackPost(rawRequest(url, eventBody, slackHeaders))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: true, expires_at: '2026-10-01T00:05:00.000Z' })
    expect(authenticateCaller).not.toHaveBeenCalled()
    expect(mintIngressAssertion).toHaveBeenCalledWith(
      expect.objectContaining({
        callerId: 'rein-slack-webhook',
        platform: 'slack',
        workspaceId: 'T1',
        platformUserId: 'U1',
        channelId: 'C1',
        eventId: 'Ev1',
        eventAt: new Date(1727471900123).toISOString(),
        source: 'http_signature',
      }),
    )
  })

  it.each([undefined, '', 'invalid', '9999999999.000000'])('never substitutes the signing time for %j', async event_ts => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    db.row = slackCallerRow
    vi.mocked(mintIngressAssertion).mockResolvedValue({ ok: true, assertion: 'ria_test', expiresAt: 'later' })
    const payload = JSON.parse(eventBody)
    payload.event.event_ts = event_ts
    const response = await slackPost(rawRequest(url, JSON.stringify(payload), slackHeaders))
    expect(response.status).toBe(200)
    expect(vi.mocked(mintIngressAssertion).mock.calls[0][0]).not.toHaveProperty('eventAt')
  })

  it('honours an explicit forwarded caller and returns the proof', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    vi.mocked(mintIngressAssertion).mockResolvedValue({
      ok: true,
      assertion: 'ria_slack',
      expiresAt: '2026-10-01T00:05:00.000Z',
    })
    const response = await slackPost(rawRequest(url, eventBody, { ...slackHeaders, ...credentialHeaders }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      assertion: 'ria_slack',
      expires_at: '2026-10-01T00:05:00.000Z',
    })
    expect(mintIngressAssertion).toHaveBeenCalledWith(
      expect.objectContaining({ callerId: 'rein-caller-1', source: 'http_signature' }),
    )
  })

  it('refuses a forwarded credential that does not authenticate', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    vi.mocked(authenticateCaller).mockResolvedValue(refuse('bad_credential', 401))
    const response = await slackPost(rawRequest(url, eventBody, { ...slackHeaders, ...credentialHeaders }))
    expect(response.status).toBe(401)
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })

  it('refuses an event that names no user', async () => {
    vi.mocked(verifySlackSignature).mockReturnValue(true)
    const noUser = JSON.stringify({
      type: 'event_callback',
      team_id: 'T1',
      event_id: 'Ev2',
      event: { type: 'message', channel: 'C1' },
    })
    const response = await slackPost(rawRequest(url, noUser, slackHeaders))
    expect(response.status).toBe(400)
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })
})

describe('POST /api/ingress/discord/interactions', () => {
  const url = 'https://example.test/api/ingress/discord/interactions'
  const discordHeaders = { 'x-signature-timestamp': '1727472000', 'x-signature-ed25519': 'ab'.repeat(64) }

  it('refuses a bad signature', async () => {
    vi.mocked(verifyDiscordSignature).mockReturnValue(false)
    const response = await discordPost(rawRequest(url, JSON.stringify({ type: 1 }), discordHeaders))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'bad_credential' })
  })

  it('answers a PING after the signature check', async () => {
    vi.mocked(verifyDiscordSignature).mockReturnValue(true)
    const response = await discordPost(rawRequest(url, JSON.stringify({ type: 1 }), discordHeaders))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ type: 1 })
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })

  it('refuses a direct interaction when no enrolled caller is configured', async () => {
    vi.mocked(verifyDiscordSignature).mockReturnValue(true)
    delete process.env.REIN_DISCORD_HTTP_CALLER_ID
    const interaction = JSON.stringify({
      id: 'I0',
      type: 2,
      guild_id: 'G1',
      channel_id: 'C1',
      member: { user: { id: 'U1' } },
    })
    const response = await discordPost(rawRequest(url, interaction, discordHeaders))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'not_configured' })
    expect(mintIngressAssertion).not.toHaveBeenCalled()
  })

  it('accepts a direct interaction with no service headers and answers the provider', async () => {
    vi.mocked(verifyDiscordSignature).mockReturnValue(true)
    db.row = discordCallerRow
    vi.mocked(mintIngressAssertion).mockResolvedValue({
      ok: true,
      assertion: 'ria_discord',
      expiresAt: '2026-10-01T00:05:00.000Z',
    })
    const interaction = JSON.stringify({
      id: 'I1',
      type: 2,
      guild_id: 'G1',
      channel_id: 'C1',
      member: { user: { id: 'U1' } },
    })
    const response = await discordPost(rawRequest(url, interaction, discordHeaders))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ type: 5 })
    expect(authenticateCaller).not.toHaveBeenCalled()
    expect(mintIngressAssertion).toHaveBeenCalledWith(
      expect.objectContaining({
        callerId: 'rein-discord-webhook',
        platform: 'discord',
        workspaceId: 'G1',
        platformUserId: 'U1',
        channelId: 'C1',
        eventId: 'I1',
        source: 'http_signature',
      }),
    )
  })

  it('honours an explicit forwarded caller and returns the proof', async () => {
    vi.mocked(verifyDiscordSignature).mockReturnValue(true)
    vi.mocked(mintIngressAssertion).mockResolvedValue({
      ok: true,
      assertion: 'ria_discord',
      expiresAt: '2026-10-01T00:05:00.000Z',
    })
    const interaction = JSON.stringify({
      id: 'I3',
      type: 2,
      guild_id: 'G1',
      channel_id: 'C1',
      member: { user: { id: 'U1' } },
    })
    const response = await discordPost(rawRequest(url, interaction, { ...discordHeaders, ...credentialHeaders }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      assertion: 'ria_discord',
      expires_at: '2026-10-01T00:05:00.000Z',
    })
  })

  it('refuses a direct interaction whose guild is outside the allowlist', async () => {
    vi.mocked(verifyDiscordSignature).mockReturnValue(true)
    db.row = discordCallerRow
    const interaction = JSON.stringify({
      id: 'I2',
      type: 2,
      guild_id: 'G-NOT-ALLOWED',
      channel_id: 'C1',
      member: { user: { id: 'U1' } },
    })
    const response = await discordPost(rawRequest(url, interaction, discordHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'platform_not_allowed' })
  })

  it('refuses a direct interaction from a revoked caller', async () => {
    vi.mocked(verifyDiscordSignature).mockReturnValue(true)
    db.row = { ...discordCallerRow, status: 'revoked' }
    const interaction = JSON.stringify({
      id: 'I4',
      type: 2,
      guild_id: 'G1',
      channel_id: 'C1',
      member: { user: { id: 'U1' } },
    })
    const response = await discordPost(rawRequest(url, interaction, discordHeaders))
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ ok: false, reason: 'caller_revoked' })
  })
})

it('reads only the resolved caller profile, never a supplied contact, and tolerates profile outages', async () => {
  vi.mocked(resolvePlatformIdentity).mockResolvedValue({ status: 'resolved', contactId: 'self-contact', isActiveContributor: false, isDirector: false })
  const profile = { name: 'Synthetic', email: 'self@example.invalid', joinedAt: '2026-01-01T00:00:00Z' }
  vi.mocked(readLinkedSelfProfile).mockResolvedValue(profile)
  const response = await resolvePost(jsonRequest('https://example.test/api/identity/resolve', { proof }, credentialHeaders))
  expect((await response.json()).profile).toEqual(profile)
  expect(readLinkedSelfProfile).toHaveBeenCalledWith('self-contact')
  vi.mocked(readLinkedSelfProfile).mockRejectedValue(new Error('offline'))
  const unavailable = await resolvePost(jsonRequest('https://example.test/api/identity/resolve', { proof }, credentialHeaders))
  expect((await unavailable.json()).profile).toBeNull()
})
