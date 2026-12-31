import 'server-only'
import { requireAdmin } from '@/lib/admin/auth'
import { rehearsalPlan, type ReleaseWindow, type Simulation } from '@/lib/admin/rehearsal-plan'
import { databaseEnvironment } from '@/lib/supabase/database-names'

type Availability = { mode: 'explicit' | 'off' } | { mode: 'temporary'; end: string }

export function inRehearsalWindow(window: ReleaseWindow | undefined, now: number) {
  if (!window || !Number.isSafeInteger(now)) return false
  const start = Date.parse(window.start)
  const end = Date.parse(window.end)
  return start <= now && now < end && end - start <= 86_400_000
    && new Date(start).toISOString() === window.start
    && new Date(end).toISOString() === window.end
}

function isFoundationProduction() {
  const env = process.env
  return process.env.NODE_ENV === 'production'
    && env.VERCEL === '1' && env.VERCEL_ENV === 'production' && env.VERCEL_TARGET_ENV === 'production'
    && Boolean(env.VERCEL_REGION?.trim())
    && /^dpl_[a-zA-Z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID ?? '')
    && /^prj_[a-zA-Z0-9]+$/.test(env.VERCEL_PROJECT_ID ?? '')
    && env.VERCEL_PROJECT_NAME === 'rein-protocol-foundation'
    && (env.VERCEL_PROJECT_PRODUCTION_URL === 'rein-protocol.org'
      || env.VERCEL_PROJECT_PRODUCTION_URL === 'www.rein-protocol.org')
    && /^rein-protocol-foundation-[a-z0-9]+-agi-studio\.vercel\.app$/.test(env.VERCEL_URL ?? '')
    && /^https:\/\/(www\.)?rein-protocol\.org\/?$/.test(process.env.NEXT_PUBLIC_SITE_URL ?? '')
    && env.VERCEL_GIT_PROVIDER === 'github'
    && env.VERCEL_GIT_REPO_OWNER === 'rein-protocol-foundation'
    && env.VERCEL_GIT_REPO_SLUG?.toLowerCase() === 'reinprotocolfoundation'
    && env.VERCEL_GIT_REPO_ID === '1328686299'
    && env.VERCEL_GIT_COMMIT_REF === 'main' && !env.VERCEL_GIT_PULL_REQUEST_ID
    && /^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA ?? '')
    && (env.DATABASE_ENVIRONMENT === undefined || env.DATABASE_ENVIRONMENT === 'prod')
    && databaseEnvironment() === 'prod'
}

function availability(simulation: Simulation): Availability {
  const override = simulation === 'budget'
    ? process.env.FOUNDATION_BUDGET_REHEARSAL_ENABLED
    : process.env.FOUNDATION_REMINDER_REHEARSAL_ENABLED
  if (override !== undefined) return { mode: override === 'true' ? 'explicit' : 'off' }
  const window = rehearsalPlan[simulation]
  if (window && isFoundationProduction() && inRehearsalWindow(window, Date.now())) {
    return { mode: 'temporary', end: window.end }
  }
  return { mode: 'off' }
}

export function rehearsalEnabled(simulation: Simulation) {
  return availability(simulation).mode !== 'off'
}

// Even allowlisted sessions must have an active row. Never query permits for this notice.
export async function readRehearsalAvailability() {
  const { user, service } = await requireAdmin()
  const { data, error } = await service.from('admin_users').select('active').eq('user_id', user.id).maybeSingle()
  if (error || data?.active !== true) return null
  return { budget: availability('budget'), reminder: availability('reminder') }
}
