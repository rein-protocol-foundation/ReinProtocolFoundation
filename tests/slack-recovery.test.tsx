import { render, screen } from '@testing-library/react'
import { hashValue } from '@/lib/agent/credentials'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminI18nProvider } from '@/components/admin-i18n'
import { SlackRecoveryForm } from '@/components/slack-recovery-form'
import { runAdminFormAction } from '@/app/admin/actions'

const { admin, rpc } = vi.hoisted(() => ({ admin: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/admin/auth', () => ({ requireAdmin: admin }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const link = '00000000-0000-4000-8000-000000000002'
const target = '00000000-0000-4000-8000-000000000003'
function form() {
  render(<AdminI18nProvider language="en"><SlackRecoveryForm linkId={link} workspace="TEST" account="U-TEST" /></AdminI18nProvider>)
  const button = screen.getByRole('button', { name: 'Open verification window', hidden: true })
  const data = new FormData(button.closest('form')!)
  data.set('expected_user', ' U-TEST ')
  data.set('target_contact_id', target)
  data.set('reason', ' Checked both records ')
  data.set('reviewed', 'yes')
  data.set('p_admin', 'forged')
  return data
}
const submit = (data: FormData) => runAdminFormAction({ status: 'idle', message: '' }, data)

describe('Slack verification review', () => {
  beforeEach(() => {
    const identities = {
      select: () => identities, eq: () => identities,
      maybeSingle: async () => ({ data: { normalized_value: 'fresh@example.test' } }),
    }
    admin.mockReset().mockResolvedValue({ user: { id: 'current-admin' }, service: { rpc, from: () => identities } })
    rpc.mockReset().mockResolvedValue({ data: true, error: null })
  })
  afterEach(() => vi.unstubAllEnvs())
  it('blocks environment-only administrators before creating a review', async () => {
    vi.stubEnv('ADMIN_EMAILS', ' FRESH@example.test ')
    expect((await submit(form())).status).toBe('error')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('uses the authenticated administrator and the reviewed form fields only', async () => {
    expect((await submit(form())).status).toBe('success')
    expect(rpc).toHaveBeenCalledWith('admin_open_slack_recovery', {
      p_reviewed_email_hash: hashValue('fresh@example.test'), p_link_id: link, p_admin: 'current-admin', p_target: target, p_expected_user: 'U-TEST', p_reason: 'Checked both records',
    })
  })
  it('cannot act without current authorization', async () => {
    admin.mockRejectedValueOnce(new Error('denied'))
    expect((await submit(form())).status).toBe('error')
    expect(rpc).not.toHaveBeenCalled()
  })
  it.each([['reviewed', ''], ['target_contact_id', 'invalid'], ['reason', '    '], ['reason', 'a'.repeat(501)], ['expected_user', '']])(
    'rejects invalid %s', async (key, value) => {
      const data = form()
      data.set(key, value)
      expect((await submit(data)).status).toBe('error')
      expect(rpc).not.toHaveBeenCalled()
    })
  it('does not report success on a stale or conflicting review', async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null })
    expect((await submit(form())).status).toBe('error')
  })
})
