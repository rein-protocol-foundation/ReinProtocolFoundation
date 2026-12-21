import 'server-only'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { databaseEnvironment } from './supabase/database-names'

function key() {
  const hex = process.env.COMMUNITY_UNSUBSCRIBE_KEY ?? ''
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw Error('Unsubscribe key unavailable')
  return Buffer.from(hex, 'hex')
}

// v1: 12-byte nonce, 16-byte authentication tag, encrypted normalized address.
export function unsubscribeToken(address: string) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), nonce)
  cipher.setAAD(Buffer.from('community-unsubscribe-v1:' + databaseEnvironment()))
  const data = Buffer.concat([cipher.update(address.trim().toLowerCase(), 'utf8'), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url')
}

export function unsubscribeAddress(token: string) {
  if (!/^[\w-]{42,512}$/.test(token)) throw Error('Invalid token')
  const data = Buffer.from(token, 'base64url')
  if (data.toString('base64url') !== token) throw Error('Invalid encoding')
  const cipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12))
  cipher.setAAD(Buffer.from('community-unsubscribe-v1:' + databaseEnvironment()))
  cipher.setAuthTag(data.subarray(12, 28))
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')
}

const fallback = 'mailto:admin@rein-protocol.org?subject=Unsubscribe'
export function unsubscribeLink(email: string) {
  if (!process.env.COMMUNITY_UNSUBSCRIBE_KEY) return fallback
  const site = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'https://www.rein-protocol.org')
  if (databaseEnvironment() === 'prod' && site.origin !== 'https://www.rein-protocol.org') return fallback
  return new URL('/api/community/unsubscribe?t=' + unsubscribeToken(email), site).href
}

export function withUnsubscribe(html: string, email: string) {
  const url = unsubscribeLink(email)
  const body = html.includes('href="' + fallback + '"') ? html.replaceAll('href="' + fallback + '"', 'href="' + url + '"')
    : html.replace(/<\/body>/i, '<p><a href="' + url + '">Unsubscribe from community emails</a></p></body>')
  if (!body.includes('href="' + url + '"')) throw Error('Missing unsubscribe footer')
  return body
}
