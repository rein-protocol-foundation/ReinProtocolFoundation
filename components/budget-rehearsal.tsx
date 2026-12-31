import { AdminForm } from '@/components/admin-form'
import { AdminSubmitButton } from '@/components/admin-submit-button'
import type { BudgetView } from '@/lib/admin/budget-rehearsal'
import type { createAdminI18n } from '@/lib/admin/i18n'

const labels = {
  pending: 'Awaiting simulation', reserved: 'Simulated hold',
  manual_review: 'Insufficient balance · manual review', no_funding_required: 'Zero request',
}

export function BudgetRehearsal({ state, t }: {
  state: BudgetView
  t: ReturnType<typeof createAdminI18n>['t']
}) {
  const { permit, run, reviewedAt, rounds, available } = state
  const held = rounds.reduce((sum, r) => sum + r.held, 0)
  const hidden = (operation: string) => <>
    <input type="hidden" name="permit" value={permit}/>
    <input type="hidden" name="run" value={run}/>
    <input type="hidden" name="operation" value={operation}/>
  </>
  const confirm = <label><input type="checkbox" name="confirm" value="yes" required/>
    {t('I confirm this is a simulation only.')}</label>
  return (
    <section key={permit} className="admin-panel">
      <h2>{t('Private budget simulation')}</h2>
      <p>{t('Simulated USD cents only. No real funds, payment, vote or financial reconciliation.')}</p>
      {available !== null && <>
        <h3>{t('Simulation {run}', { run })}</h3>
        <p>{t('Starting balance {available} · Held {held} · Remaining {left}', { available, held, left: available - held })}</p>
        <ol>{rounds.map(r => <li key={r.slot}>
          {t('Requested {amount} · Held {held}', { amount: r.requested, held: r.held })} · {t(labels[r.outcome])}
          {r.outcome === 'pending' && <AdminForm actionId="budget_rehearsal" resetKey={run + '-' + r.slot}
            successMessage="Simulation recorded. No real funds involved.">
            {hidden('reserve')}
            <input type="hidden" name="slot" value={r.slot}/>
            {confirm}
            <AdminSubmitButton>{t('Simulate round {slot}', { slot: r.slot })}</AdminSubmitButton>
          </AdminForm>}
        </li>)}</ol>
        {reviewedAt ? <p>{t('Declaration recorded for the simulated budget check on behalf of Admin. Verify the independent review separately.')} · {reviewedAt}</p>
          : rounds.every(r => r.outcome !== 'pending') && <AdminForm actionId="budget_rehearsal" resetKey={'review-' + run}
            successMessage="Simulation recorded. No real funds involved.">
            {hidden('review')}
            <label>{t('Total simulated holds in cents')}<input name="held" inputMode="numeric" required/></label>
            <label>{t('Number of rounds needing manual review')}<input name="manual" inputMode="numeric" required/></label>
            <label><input type="checkbox" name="operator" value="mac_mini_codex_for_admin" required/>
              {t('I am the independent Mac mini Codex reviewer acting for Admin. I checked all simulated receipts.')}</label>
            {confirm}
            <AdminSubmitButton>{t('Record simulation check')}</AdminSubmitButton>
          </AdminForm>}
      </>}
      {(!run || reviewedAt) && <AdminForm actionId="budget_rehearsal" resetKey={'open-' + run}
        successMessage="Simulation recorded. No real funds involved.">
        {hidden('open')}
        <label>{t('Simulated starting balance in cents')}<input name="available" inputMode="numeric" placeholder="1000" required/></label>
        <label>{t('Two to ten round requests in cents, separated by commas (0–1000000 each)')}
          <input name="requests" maxLength={100} placeholder="600, 600, 400" required/></label>
        {confirm}
        <AdminSubmitButton>{t('Freeze new simulated requests')}</AdminSubmitButton>
      </AdminForm>}
    </section>
  )
}
