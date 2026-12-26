import { notFound } from 'next/navigation'
import { listMaterials } from '@/lib/admin/event-materials'
import MaterialPanel from '../panel'

export default async function EventMaterials({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await listMaterials(id)
  if (!access) notFound()
  return <MaterialPanel key={access.grant} event={id} access={access} />
}
