import { unsubscribeKey } from '@/lib/unsubscribe'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { databaseEnvironment } from '@/lib/supabase/database-names'

const headers = { 'Cache-Control': 'private, no-store' }

// The Nori host has a send-only key. Never return contact addresses or the site's Resend credential.
export async function POST(request: Request) {
  const key = unsubscribeKey()
  const apiKey = process.env.RESEND_API_KEY
  if (databaseEnvironment() !== 'prod' || !/^[a-f0-9]{64}$/i.test(key) || !apiKey) {
    return new Response(null, { status: 503, headers })
  }
  const mac = (value: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(value).digest('hex')
  const stamp = request.headers.get('X-Review-Time') ?? ''
  const actual = Buffer.from(request.headers.get('Authorization') ?? '')
  const expected = Buffer.from('Bearer ' + mac('exclusions-v1:' + stamp))
  if (!/^\d{13}$/.test(stamp) || Math.abs(Date.now() - Number(stamp)) > 60_000 ||
      actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return new Response(null, { status: 403, headers })
  }

  try {
    const excluded: string[] = []
    const cursors = new Set<string>()
    const url = new URL('https://api.resend.com/contacts?limit=100')
    const signal = AbortSignal.timeout(12_000)
    for (;;) {
      const response = await fetch(url, { signal, redirect: 'error', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + apiKey } })
      if (!response.ok) throw Error()
      const page = await response.json()
      if (!Array.isArray(page.data) || typeof page.has_more !== 'boolean') throw Error()
      for (const contact of page.data) {
        if (typeof contact.email !== 'string' || typeof contact.unsubscribed !== 'boolean') throw Error()
        if (contact.unsubscribed) excluded.push(mac('address-v1:' + stamp + ':' + contact.email.trim().toLowerCase()))
      }
      if (!page.has_more) return Response.json({ stamp, excluded }, { headers })
      const after = page.data.at(-1)?.id
      if (typeof after !== 'string' || !after || cursors.has(after)) throw Error()
      cursors.add(after)
      url.searchParams.set('after', after)
    }
  } catch {
    return new Response(null, { status: 503, headers })
  }
}
