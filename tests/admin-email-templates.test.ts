// @vitest-environment node
import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { requireAdmin } from '@/lib/admin/auth'
import { GET } from '@/app/admin/email-templates/route'
import { weeklyUpdatesLayout, weeklyUpdatesSample } from '@/lib/weekly-updates'

vi.mock('@/lib/admin/auth', () => ({ requireAdmin: vi.fn() }))

it('requires a website admin before returning the gallery', async () => {
  vi.mocked(requireAdmin).mockRejectedValueOnce(new Error('not_authorized'))
  await expect(GET()).rejects.toThrow('not_authorized')
})

it('serves a private standalone gallery with an inert weekly sample', async () => {
  const response = await GET()
  const html = await response.text()
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]
  const digest = createHash('sha256').update(script).digest('base64')
  expect(response.headers.get('Content-Security-Policy')).toContain(`script-src 'sha256-${digest}'`)
  expect(html).toContain('sandbox="allow-same-origin"')
  const data = JSON.parse(html.match(/<script id="email-data" type="application\/json">(.*?)<\/script>/)![1])
  const sample = data.catalog.find((entry: { id: string }) => entry.id === 'weekly-updates')
  expect(sample.html).toBe(weeklyUpdatesSample.html)
  expect(sample.html).toContain('https://www.rein-protocol.org/api/community/unsubscribe?preview=1')
  expect(sample.html).toContain('December 21, 2026')
  expect(sample.html).not.toMatch(/WEEK OF|2026-12-14/i)
  expect(sample.html).not.toMatch(/{{|[?&]t=/)
  expect(weeklyUpdatesLayout.match(/{{unsubscribe}}/g)).toHaveLength(1)
  expect(weeklyUpdatesLayout.match(/{{content}}/g)).toHaveLength(1)
})
