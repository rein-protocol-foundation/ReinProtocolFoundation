'use server'

import { z } from 'zod'
import { materialRequest, submission, type MaterialPreview } from '@/lib/admin/event-materials'

const request = z.object({
  event: z.uuid(), grant: z.uuid(), id: z.uuid(),
  action: z.enum(['submit', 'preview', 'check', 'accept', 'revoke']),
})

export async function actOnMaterial(form: FormData): Promise<MaterialPreview | boolean> {
  const parsed = request.safeParse(Object.fromEntries(form))
  if (!parsed.success) return false
  const { event, grant, id, action } = parsed.data
  const confirmed = form.get('confirmed') === 'on'
  if (action === 'accept' && !confirmed) return false
  const fields = action === 'submit' ? await submission(form) : { p_confirmed: confirmed }
  if (!fields) return false
  const data = await materialRequest(event, action, { p_grant: grant, p_id: id, ...fields })
  if (!data) return false
  return action === 'preview' ? data : data.ok === true
}
