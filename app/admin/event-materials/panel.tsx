'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { useRouter } from 'next/navigation'
import { useAdminI18n } from '@/components/admin-i18n'
import type { MaterialList, MaterialPreview } from '@/lib/admin/event-materials'
import { actOnMaterial } from './actions'

const labels = { photo: 'Photo', anonymous_feedback: 'Anonymous feedback', venue_record: 'Venue record' }

export default function MaterialPanel({ event, access }: { event: string, access: MaterialList }) {
  const { t, locale } = useAdminI18n()
  const router = useRouter()
  const date = (value: string) => new Date(value).toLocaleString(locale, {
    timeZone: 'America/Los_Angeles', timeZoneName: 'short',
  })
  const submissionId = useRef<string | null>(null)
  const [kind, setKind] = useState('anonymous_feedback')
  const [preview, setPreview] = useState<{ id: string, content: MaterialPreview } | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const view = useRef(0)

  // Do not restore a preview from browser history or an in-flight response.
  useEffect(() => {
    function hide() {
      view.current++
      flushSync(() => setPreview(null))
    }
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [])

  // A different session can revoke while this tab is visible. Renew only
  // the display permission, never fetch another copy of the material.
  useEffect(() => {
    if (!preview) return
    const request = new FormData()
    request.set('event', event)
    request.set('grant', access.grant)
    request.set('id', preview.id)
    request.set('action', 'check')
    let active = true
    let timer: ReturnType<typeof setTimeout>
    function close() {
      if (!active) return
      active = false
      setPreview(null)
      setMessage(t('Preview closed. Check your access before reopening.'))
    }
    async function check() {
      timer = setTimeout(close, 3000)
      const allowed = await actOnMaterial(request).catch(() => false)
      if (!active) return
      clearTimeout(timer)
      if (allowed !== true) close()
      else timer = setTimeout(check, 5000)
    }
    timer = setTimeout(check, 5000)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [preview, event, access.grant, t])

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    const action = String(data.get('action'))
    if (action === 'submit') data.set('id', submissionId.current ??= crypto.randomUUID())
    data.set('event', event)
    data.set('grant', access.grant)
    const currentView = ++view.current
    setBusy(true)
    setPreview(null)
    setMessage('')
    try {
      const result = await actOnMaterial(data)
      if (!result) {
        setMessage(t('Check your entries and access. This material may no longer be available.'))
      } else if (typeof result === 'object') {
        if (!document.hidden && currentView === view.current) setPreview({ id: String(data.get('id')), content: result })
      } else {
        if (action === 'submit') {
          submissionId.current = null
          form.reset()
          setKind('anonymous_feedback')
        }
        setMessage(t(action === 'revoke' ? 'Access revoked.' : action === 'accept' ? 'Review recorded.' : 'Saved privately.'))
        router.refresh()
      }
    } catch {
      setMessage(t('Result unknown. Refresh and check the list before retrying.'))
    } finally {
      setBusy(false)
    }
  }

  return <main className="admin-main">
    <header className="admin-heading"><div>
      <p className="eyebrow">{t('Private event materials')}</p><h1>{access.title}</h1>
      <p>{t('Pilot only. Acceptance starts the 30-day retention period. It does not publish or authorize payment.')}</p>
    </div></header>
    {access.lead && <section className="admin-panel">
      <h2>{t('Add evidence for private review')}</h2>
      <form method="post" autoComplete="off" className="admin-form" onSubmit={submit}>
        <input type="hidden" name="action" value="submit"/>
        <label>{t('Facts verified by the event lead')}<textarea required name="facts" maxLength={2000}/></label>
        <label>{t('Evidence type')}<select name="kind" value={kind} onChange={e => setKind(e.target.value)}>
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
        </select></label>
        {kind === 'photo'
          ? <label>{t('Consented photo only (JPEG or PNG, up to 1 MiB)')}<input type="file" required name="photo" accept="image/jpeg,image/png"/></label>
          : <label>{t('Remove names and identifying details. No photo required.')}<textarea required name="evidence" maxLength={4000}/></label>}
        <label>{t('Source and permission for this private review')}<textarea required name="permission" maxLength={500}/></label>
        <label><input type="checkbox" name="confirmed" required/> {t('As event lead I verified these facts and permission for this material.')}</label>
        <button className="admin-button" disabled={busy}>{t('Save privately')}</button>
      </form>
    </section>}
    <p role="status">{message}</p>
    {!access.items.length && <p>{t('No materials submitted.')}</p>}
    {access.items.map(item => {
      const content = preview?.id === item.id && !item.revoked && !item.expired ? preview.content : null
      return <section className="admin-panel" key={item.id}>
        <h2>{t(labels[item.kind])}</h2>
        <p><code>{item.id}</code></p>
        <p>{date(item.confirmedAt)} · {t(item.revoked ? 'Revoked' : item.expired ? 'Expired' : item.acceptedAt ? 'Accepted' : 'Awaiting review')}</p>
        {item.acceptedAt && <p>{t('Accepted')} · {date(item.acceptedAt)}</p>}
        {!item.revoked && !item.expired && <>
          {access.reviewer && <form method="post" className="admin-form" onSubmit={submit}>
            <input type="hidden" name="id" value={item.id}/>
            <input type="hidden" name="action" value={content && !item.acceptedAt ? 'accept' : 'preview'}/>
            {content ? <>
              <h3>{t('Facts verified by the event lead')}</h3><p>{content.facts}</p>
              <h3>{t('Source and permission for this private review')}</h3><p>{content.permission}</p>
              {item.kind === 'photo'
                ? <img src={content.evidence} alt={t('Private event photo')} style={{ maxWidth: '100%' }}/>
                : <p style={{ whiteSpace: 'pre-wrap' }}>{content.evidence}</p>}
              {!item.acceptedAt && <>
                <label><input type="checkbox" name="confirmed" required/> {t('I personally reviewed this material.')}</label>
                <button className="admin-button" disabled={busy}>{t('Accept for the pilot')}</button>
              </>}
              <button type="button" className="admin-button admin-button--quiet" onClick={() => setPreview(null)}>{t('Close preview')}</button>
            </> : <button className="admin-button" disabled={busy}>{t('Preview privately')}</button>}
          </form>}
          <form method="post" className="admin-form" onSubmit={submit}>
            <input type="hidden" name="id" value={item.id}/>
            <input type="hidden" name="action" value="revoke"/>
            <button className="admin-button admin-button--quiet" disabled={busy}>{t('Revoke access to this material')}</button>
          </form>
        </>}
      </section>
    })}
  </main>
}
