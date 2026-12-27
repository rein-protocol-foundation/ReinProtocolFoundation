import { z } from 'zod'
import { readJsonBody } from '@/app/api/identity/_http'
import { hashServiceCredential, hashValue } from '@/lib/agent/credentials'
import { authenticateCaller, readCallerHeaders } from '@/lib/agent/service-callers'
import { requireSecretClient } from '@/lib/supabase/secret'

const headers = { 'Cache-Control': 'private, no-store' }
const deny = (status: number) => new Response(null, { status, headers })
const instant = z.iso.datetime().regex(/T\d\d:\d\d:\d\d(?:\.\d{3})?Z$/)
  .refine(value => new Date(value).toISOString() === value.replace(/(:\d\d)Z$/, '$1.000Z'))
const text = z.string().max(400).regex(/\S/)
const count = z.int().min(0).max(100000)
const route = z.enum(['fast_review', 'owner_review', 'proxy_review', 'board_review'])
// Preserve the field order of the author-confirmed #599 document.
const materials = z.strictObject({
  purpose: text, audience: text, registration: text, agenda: text, deliverables: text, riskPlan: text,
  format: z.enum(['online', 'in_person', 'hybrid']), startAt: instant,
  timeZone: z.string().min(1).max(64).refine(timeZone => {
    try { new Intl.DateTimeFormat('en', { timeZone }); return true } catch { return false }
  }),
  durationMinutes: z.int().positive(), expectedAttendance: count, capacity: count,
  routineExchange: z.boolean(), participantFeeMinor: z.int().nonnegative(),
  reimbursementExpected: z.boolean(), contractualCommitments: z.boolean(), noHiddenCosts: z.boolean(),
  sensitiveRisk: z.boolean(), externalEndorsement: z.boolean(), otherExceptions: z.boolean(),
  venue: text.optional(), venueConfirmed: z.boolean().optional(), budgetItems: text.optional(), estimateBasis: text.optional(),
})
const id = z.uuidv4()
const document = {
  id, voteType: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), title: z.string().max(200).regex(/\S/),
  summary: z.string().max(4000), requestedMinor: z.int().min(0).max(2147483647),
  currency: z.string().regex(/^[A-Z]{3}$/), eventMaterials: materials, reviewRoute: route,
  opensAt: instant, closesAt: instant,
}
const preparation = z.strictObject(document)
const proof = z.strictObject({ assertion: z.string().min(1).max(512) })
const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('prepare'), proof, input: preparation }),
  z.strictObject({ action: z.literal('submit'), proof, input: z.strictObject({ ...document, confirmationId: id }) }),
  z.strictObject({ action: z.literal('status'), proof, input: z.strictObject({ id }) }),
])

function consistent(input: z.infer<typeof preparation>) {
  const event = input.eventMaterials
  if (event.expectedAttendance > event.capacity || (event.format !== 'online' && !event.venue)) return false
  if (input.requestedMinor > 0 ? !event.budgetItems || !event.estimateBasis :
    event.reimbursementExpected || event.contractualCommitments || !event.noHiddenCosts) return false
  try {
    const { summary } = JSON.parse(input.summary)
    return (summary === null || typeof summary === 'string') &&
      input.summary === JSON.stringify({ reviewOnly: input.reviewRoute, summary, event })
  } catch { return false }
}

const base = {
  ok: z.literal(true), proposalId: id, roundId: z.uuid(), version: z.literal(1),
  reviewRoute: route, approved: z.literal(false), authorizesSpending: z.literal(false),
}
const prepared = z.strictObject({ ...base, status: z.literal('prepared'), confirmationId: id, expiresAt: z.iso.datetime() })
const receipt = z.strictObject({
  ...base, receiptId: id, approved: z.boolean(),
  status: z.enum(['pending', 'paused', 'board_recheck_required', 'approved', 'rejected',
    'withdrawn', 'selected', 'not_selected', 'no_winner']),
}).refine(value => value.approved === (value.status === 'approved') &&
  !(value.reviewRoute === 'board_review' ? ['approved', 'rejected'] :
    ['selected', 'not_selected', 'no_winner']).includes(value.status))
const blocked = z.strictObject({ ok: z.literal(false), reason: z.enum(['review_paused', 'board_recheck_required']) })

export async function POST(request: Request) {
  if (process.env.FOUNDATION_EVENTS_REVIEW_ENABLED !== 'true') return deny(403)
  const credentials = readCallerHeaders(request)
  if (!credentials) return deny(401)
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(415)
  try {
    const parsed = requestSchema.safeParse(await readJsonBody(request))
    if (!parsed.success || (parsed.data.action !== 'status' && !consistent(parsed.data.input))) return deny(400)
    const { action, input, proof } = parsed.data
    const auth = await authenticateCaller(request, { scope: action === 'status' ? 'governance.read' : 'governance.propose' })
    if (!auth.ok) return deny(403)
    const { data, error } = await requireSecretClient().rpc('events_review', {
      p_caller: auth.caller.callerId, p_digest: hashServiceCredential(credentials.secret),
      p_assertion: hashValue(proof.assertion), p_action: action, p_input: input,
    })
    if (error) return deny(503)
    const refusal = blocked.safeParse(data)
    if (refusal.success) return Response.json(refusal.data, { status: 409, headers })
    const response = (action === 'prepare' ? prepared : receipt).safeParse(data)
    if (!response.success || response.data.proposalId !== input.id ||
      ('reviewRoute' in input && input.reviewRoute !== response.data.reviewRoute)) return deny(403)
    return Response.json(response.data, { headers })
  } catch { return deny(503) }
}
