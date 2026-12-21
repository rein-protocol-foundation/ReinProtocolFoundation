import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { requireAdmin } from '@/lib/admin/auth'

export async function GET() {
  await requireAdmin()
  const html = await readFile(join(process.cwd(), 'docs/outreach/email-templates.html'), 'utf8')
  // Allow only the generated gallery controller. Messages stay in a script-free sandbox.
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  if (!script) throw new Error('Missing email gallery controller')
  const hash = createHash('sha256').update(script).digest('base64')
  return new Response(html, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; frame-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'X-Robots-Tag': 'noindex, nofollow',
  } })
}
