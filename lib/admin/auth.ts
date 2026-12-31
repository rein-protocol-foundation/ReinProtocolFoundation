import 'server-only'
import { cache } from 'react'
import { redirect } from 'next/navigation'
import { adminEmails } from '@/lib/env'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { requireSecretClient } from '@/lib/supabase/secret'

export async function isAllowedAdminUser(user: { id: string; email?: string }) {
  if (!user.email) return false
  if (adminEmails().has(user.email.toLowerCase())) return true
  const { data, error } = await requireSecretClient().from('admin_users').select('active').eq('user_id', user.id).maybeSingle()
  if (error) throw new Error('admin_authorization_unavailable')
  return Boolean(data?.active)
}

export const requireAdmin = cache(async function requireAdmin() {
  const authClient = await createSupabaseServerClient()
  if (!authClient) redirect('/admin/login?error=not_configured')
  const { data: { user } } = await authClient.auth.getUser()
  if (!user?.email) redirect('/admin/login')
  const email = user.email.toLowerCase()
  const service = requireSecretClient()
  const seen = { email, last_seen_at: new Date().toISOString() }
  if (adminEmails().has(email)) {
    // Only the configured bootstrap allowlist can provision an administrator.
    await service.from('admin_users').upsert({ user_id: user.id, ...seen, active: true }, { onConflict: 'user_id' })
  } else {
    // Check membership and touch the same row atomically. A concurrent disable
    // or deletion must leave no matching row and can never be undone by login.
    const { data, error } = await service.from('admin_users').update(seen)
      .eq('user_id', user.id).eq('active', true).select('active').maybeSingle()
    if (error || data?.active !== true) redirect('/admin/login?error=not_authorized')
  }
  return { user, service }
})

export async function isAllowedAdminEmail(email: string) {
  const normalized = email.toLowerCase()
  if (adminEmails().has(normalized)) return true
  const service = requireSecretClient()
  const { data, error } = await service.from('admin_users').select('active').eq('email', normalized).maybeSingle()
  if (error) throw new Error('admin_authorization_unavailable')
  return Boolean(data?.active)
}
