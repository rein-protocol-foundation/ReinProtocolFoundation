// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { actOnMaterial } from '@/app/admin/event-materials/actions'
import { listMaterials } from '@/lib/admin/event-materials'
import { createEvent } from '@/app/admin/actions'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), rpc: vi.fn(), storage: vi.fn(), upload: vi.fn(), from: vi.fn(), requireAdmin: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: () => ({ auth: { getUser: mocks.getUser } }) }))
vi.mock('@/lib/supabase/secret', () => ({ requireSecretClient: () => ({ rpc: mocks.rpc }) }))
vi.mock('@/lib/admin/auth', () => ({ requireAdmin: mocks.requireAdmin }))
vi.mock('@/lib/email', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const event = crypto.randomUUID(), grant = crypto.randomUUID(), id = crypto.randomUUID(), user = crypto.randomUUID()
const photo = new File([Buffer.from('89504e470d0a1a0a','hex')], 'synthetic.png', { type: 'image/png' })
function form(fields: Record<string, string> = {}) {
  const data = new FormData()
  for (const [key, value] of Object.entries({
    event, grant, id, action: 'submit', kind: 'anonymous_feedback', facts: ' One session ',
    permission: ' Private review only ', confirmed: 'on', evidence: ' Helpful ', ...fields,
  })) data.set(key, value)
  return data
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getUser.mockResolvedValue({ data: { user: { id: user } }, error: null })
  mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null })
  mocks.requireAdmin.mockResolvedValue({ user: { id: user }, service: { storage: { from: mocks.storage }, from: mocks.from } })
})

it.each(['anonymous_feedback', 'venue_record'])('submits %s without a photo or public write', async kind => {
  const data = form({ kind, actor: 'forged', reviewer: 'forged', status: 'published' })
  data.set('photo', new File([], ''))
  expect(await actOnMaterial(data)).toBe(true)
  expect(mocks.rpc).toHaveBeenCalledWith('event_material_action', {
    p_actor: user, p_event: event, p_id: id, p_grant: grant, p_kind: kind, p_action: 'submit', p_confirmed: true,
    p_payload: { facts: 'One session', permission: 'Private review only', evidence: 'Helpful' },
  })
  expect(mocks.requireAdmin).not.toHaveBeenCalled()
  expect(mocks.storage).not.toHaveBeenCalled()
})

it.each<Record<string, string>>([{ facts: ' ' }, { permission: '' }, { confirmed: '' }, { evidence: ' ' }, { grant: '' },
  { action: 'publish' }, { kind: 'other' }, { kind: 'photo' }, { action: 'accept', confirmed: '' }])(
  'fails closed before RPC for %o', async overrides => {
    expect(await actOnMaterial(form(overrides))).toBe(false)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

it('keeps a photo in the private payload and rejects mixed, oversized or mislabeled evidence', async () => {
  const data = form()
  data.set('photo', photo)
  expect(await actOnMaterial(data)).toBe(false)
  data.set('kind', 'photo')
  data.delete('evidence')
  for (const file of [new File(['<svg/>'], 'fake.png', { type: 'image/png' }),
    new File([new Uint8Array(1048577)], 'large.png', { type: 'image/png' })]) {
    data.set('photo', file)
    expect(await actOnMaterial(data)).toBe(false)
  }
  data.set('photo', photo)
  expect(await actOnMaterial(data)).toBe(true)
  expect(mocks.rpc).toHaveBeenCalledTimes(1)
  expect(mocks.rpc.mock.calls[0][1].p_payload.evidence).toBe('data:image/png;base64,iVBORw0KGgo=')
  expect(mocks.storage).not.toHaveBeenCalled()
})

it('checks the session on every preview and never returns an earlier payload after refusal', async () => {
  const payload = { facts: 'one session', evidence: 'test', permission: 'private' }
  const request = form({ action: 'preview' })
  mocks.rpc.mockResolvedValueOnce({ data: payload }).mockResolvedValueOnce({ data: null })
  expect(await actOnMaterial(request)).toEqual(payload)
  expect(await actOnMaterial(request)).toBe(false)
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error('no session') })
  expect(await actOnMaterial(request)).toBe(false)
  expect(await listMaterials(event)).toBeNull()
  expect(mocks.rpc).toHaveBeenCalledTimes(2)
  expect(mocks.getUser).toHaveBeenCalledTimes(4)
})

it('strips extra raw data from the initial list and ignores a supplied actor on revoke', async () => {
  const list = { title: 'Fixture', grant, lead: true, reviewer: false, items: [] }
  mocks.rpc.mockResolvedValueOnce({ data: { ...list, payload: 'private' } })
  expect(await listMaterials(event)).toEqual(list)
  expect(await actOnMaterial(form({ action: 'revoke', p_actor: 'forged' }))).toBe(true)
  expect(mocks.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_actor: user, p_action: 'revoke', p_id: id })
})

it('requires explicit public intent on the original Gather image path and preserves public uploads', async () => {
  const data = form({ slug: 'fixture', timezone: 'UTC', external_registration_url: 'https://example.org',
    relationship: 'Independent', image_source: 'test', image_alt: 'test', image_permission_notes: 'test',
    starts_at: '2030-01-01T10:00', ends_at: '2030-01-01T11:00' })
  data.set('image', photo)
  await expect(createEvent(data)).rejects.toThrow(/Confirm public image/)
  expect(mocks.storage).not.toHaveBeenCalled()
  data.set('public_image','on')
  mocks.storage.mockReturnValue({ upload: mocks.upload, getPublicUrl: () => ({ data: { publicUrl: 'https://example.org/photo' } }) })
  mocks.upload.mockResolvedValue({ error: null })
  const insert = vi.fn(() => ({ select: () => ({ single: () => ({ data: { id: event } }) }) }))
  mocks.from.mockReturnValue({ insert })
  await createEvent(data)
  expect(mocks.storage).toHaveBeenCalledWith('community-images')
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({ image_url: 'https://example.org/photo' }))
})
