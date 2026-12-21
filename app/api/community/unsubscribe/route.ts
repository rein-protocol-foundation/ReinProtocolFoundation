import { unsubscribeAddress } from '@/lib/unsubscribe'
import { requireSecretClient } from '@/lib/supabase/secret'

const headers = {
  'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Robots-Tag': 'noindex, nofollow', 'Content-Type': 'text/html; charset=utf-8',
}
function page(content: string, status = 200) {
  return new Response('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Rein email preferences</title><main><h1>Rein Protocol Foundation</h1>' + content + '</main></html>', { headers, status })
}
function address(request: Request) {
  try { return unsubscribeAddress(new URL(request.url).searchParams.get('t') ?? '') } catch { return null }
}
const invalid = () => page('This link is invalid. Contact admin@rein-protocol.org to unsubscribe.', 400)

// Mail scanners may open links. Only explicit form submissions can change preferences.
const demo = (request: Request) => new URL(request.url).searchParams.get('preview') === '1'
const prompt = '<p>Stop weekly updates and other community announcements. Security and requested service emails will continue.</p><form method="post"><button name="confirm" value="yes">Unsubscribe</button></form>'
export function GET(request: Request) {
  if (demo(request)) return page('<strong>Preview only. No subscription will change.</strong>' + prompt)
  if (!address(request)) return invalid()
  return page(prompt)
}

export async function POST(request: Request) {
  if (demo(request)) {
    const form = await request.formData().catch(() => null)
    if (new URL(request.url).searchParams.has('t') || form?.get('confirm') !== 'yes') return invalid()
    return page('Preview complete. No subscription was changed.')
  }
  const email = address(request)
  if (!email) return invalid()
  const form = await request.formData().catch(() => null)
  const oneClick = form?.get('List-Unsubscribe') === 'One-Click'
  if (!oneClick && form?.get('confirm') !== 'yes') return invalid()
  try {
    const at = new Date().toISOString()
    const { error } = await requireSecretClient().from('community_participants')
      .update({ subscription_status: 'unsubscribed', unsubscribed_at: at, updated_at: at })
      .eq('email', email).eq('subscription_status', 'subscribed')
    if (error) throw Error()
    return oneClick ? new Response(null, { status: 200, headers }) : page('You are unsubscribed from community emails.')
  } catch {
    return page('Please retry or contact admin@rein-protocol.org to unsubscribe.', 503)
  }
}
