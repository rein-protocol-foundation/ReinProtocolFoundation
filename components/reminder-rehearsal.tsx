import { AdminForm } from '@/components/admin-form'
import { AdminSubmitButton } from '@/components/admin-submit-button'
import type { RehearsalView } from '@/lib/admin/reminder-rehearsal'
import type { createAdminI18n } from '@/lib/admin/i18n'

type Props = {
  event: string
  state: RehearsalView
  t: ReturnType<typeof createAdminI18n>['t']
}

export function ReminderRehearsal({ event, state, t }: Props) {
  const { version } = state
  const time = (value: string) => new Date(value).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  const labels = {
    ready: 'Ready for authorization', active: 'Rehearsal active', handoff: 'Awaiting acceptance',
    cancelled: 'Rehearsal cancelled',
  }
  function action(operation: string, label: string, confirm?: string, hours?: number) {
    return (
      <AdminForm actionId="reminder_rehearsal" resetKey={event + version + operation}
        successMessage="Rehearsal updated. No message sent.">
        <input type="hidden" name="event_id" value={event}/>
        <input type="hidden" name="operation" value={operation}/>
        <input type="hidden" name="version" value={version}/>
        {hours && <input type="hidden" name="hours" value={hours}/>}
        {operation === 'reschedule' && <label>{t('New simulated start (UTC)')}
          <input type="datetime-local" name="start" required/></label>}
        {confirm && <label><input type="checkbox" name="confirm" value="yes" required/>{t(confirm)}</label>}
        <AdminSubmitButton>{t(label)}</AdminSubmitButton>
      </AdminForm>
    )
  }
  const release = () => action('release', 'Release draft protection', 'I understand that a separate action could now publish this draft.')
  if (state.expired) return (
    <section className="admin-panel">
      <h2>{t('Private reminder rehearsal')}</h2>
      <p>{t('Authorization ended')} · v{version}</p>
      {release()}
    </section>
  )
  const { phase, owner, lead } = state
  return (
    <section className="admin-panel">
      <h2>{t('Private reminder rehearsal')}</h2>
      <p>{t('Simulation only. No messages, live schedule changes or publication. This draft is protected.')}</p>
      <p>{t(labels[phase])} · v{version} · {t('Valid until')} {time(state.until)}</p>
      <p>{t('Simulated start')} {time(state.start)} · {t('Quiet hours use')} {state.zone}</p>
      {phase === 'ready' && owner && action('start', 'Start rehearsal', 'I authorize this private simulation.')}
      {phase === 'cancelled' && owner && action('restore', 'Restore as a new version', 'I authorize a new simulation without replay.')}
      {phase === 'handoff' && !lead && action('accept', 'Accept handoff', 'I accept this private rehearsal.')}
      {phase === 'active' && lead && <>
        {state.slots.map(slot => <div key={slot.hours}>
          <p>{t('{hours} hours before', { hours: slot.hours })} · {slot.available ? time(slot.due) : t('Unavailable or already simulated')}</p>
          {slot.available && action('simulate', 'Record simulated reminder', undefined, slot.hours)}
          {slot.canDelay && action('delay', 'Delay one hour once', undefined, slot.hours)}
        </div>)}
        {action('reschedule', 'Change simulated start')}
        {state.alternate && action('offer', 'Offer to the other authorized administrator')}
      </>}
      {(lead || owner) && phase !== 'cancelled' && action('cancel', 'Cancel rehearsal')}
      {owner && phase === 'cancelled' && release()}
      <h3>{t('Simulated receipts only')}</h3>
      <ol>{state.receipts.map(receipt => <li key={receipt.version}>
        v{receipt.version} · {t('{hours} hours before', { hours: receipt.hours })} · {time(receipt.due)}
      </li>)}</ol>
    </section>
  )
}
