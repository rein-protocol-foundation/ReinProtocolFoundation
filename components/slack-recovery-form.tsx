'use client'

import { AdminForm } from '@/components/admin-form'
import { useAdminI18n } from '@/components/admin-i18n'
import { AdminSubmitButton } from '@/components/admin-submit-button'

export function SlackRecoveryForm({ linkId, workspace, account }: { linkId: string; workspace: string; account: string }) {
  const { t } = useAdminI18n()
  return (
    <details>
      <summary>{t('Reopen Slack verification')} · {workspace} / {account}</summary>
      <p>{t('The link stays revoked. The account must start again in Slack and verify the registered email within 30 minutes. No roles are granted.')}</p>
      <p>{t('Use the original registered identity. Only a deleted or unidentified source can move to a separate manual registration.')}</p>
      <AdminForm actionId="open_slack_recovery" successMessage="Verification opened for 30 minutes. No account has been linked.">
        <input type="hidden" name="link_id" value={linkId} />
        <label>{t('Retype the Slack user ID')}<input name="expected_user" autoComplete="off" required /></label>
        <label>{t('Verified target Rein identity ID')}<input name="target_contact_id" required /></label>
        <label>{t('Review reason (omit codes and personal details)')}<textarea name="reason" minLength={10} maxLength={500} required /></label>
        <label><input type="checkbox" name="reviewed" value="yes" required />{t('I checked current Slack ownership and the intended registered identity.')}</label>
        <AdminSubmitButton>{t('Open verification window')}</AdminSubmitButton>
      </AdminForm>
    </details>
  )
}
