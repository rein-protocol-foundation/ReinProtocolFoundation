import type { PublicResource } from '@/lib/community/types'

const genericPrerequisiteNote = 'Prerequisite tags are curator guidance unless explicitly identified as a provider requirement.'

export function ResourceCard({ resource, language }: { resource: PublicResource; language?: string }) {

  const edition = Array.isArray(resource.languages) && resource.languages.find(item => item?.code === language && /^https?:\/\//i.test(item.url))
  return (
    <article className="resource-card">
      <span className="resource-card__meta">
        {resource.resource_type} · {resource.language}{resource.difficulty ? ` · ${resource.difficulty}` : ''}
      </span>
      <h3><a href={edition ? edition.url : resource.public_url}>{resource.title}</a></h3>
      {resource.background && resource.background !== genericPrerequisiteNote && <p><strong>Background:</strong> {resource.background}</p>}
      <p className="resource-card__summary">{resource.summary}</p>
    </article>
  )
}
