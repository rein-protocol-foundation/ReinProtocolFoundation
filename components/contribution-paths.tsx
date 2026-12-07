import Link from 'next/link'
import { Suspense } from 'react'
import { getPublicSiteSettings } from '@/lib/community/data'

async function GitHubProposalLinks() {
  const settings = await getPublicSiteSettings(['github_repository_url', 'github_event_url', 'github_campus_url', 'github_technical_url'])
  const repository = settings.github_repository_url ?? 'https://github.com/rein-protocol-foundation/ReinProtocolFoundation'
  const links = [
    { label: 'Event proposal', href: settings.github_event_url ?? `${repository}/issues/new?template=event-proposal.yml` },
    { label: 'Campus volunteer', href: settings.github_campus_url ?? `${repository}/issues/new?template=campus-volunteer.yml` },
    { label: 'Technical contribution', href: settings.github_technical_url ?? `${repository}/issues/new?template=technical-contribution.yml` },
  ]
  return <ul className="github-contribution-links">{links.map(({ label, href }) => <li key={label}><a href={href} target="_blank" rel="noreferrer">{label}</a></li>)}</ul>
}

export function ContributionPaths({ headingLevel = 3 }: { headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  return <ul className="contribution-list">
    <li>
      <Heading>Become a Contributor</Heading>
      <p>Apply to help organize events, give talks, or support others learning about AI agents.</p>
      <Link href="/community/contribute/apply" className="text-action">Apply privately</Link>
    </li>
    <li>
      <Heading>Propose a project</Heading>
      <p>Suggest an event, a campus activity, or a technical contribution on GitHub.</p>
      <div className="github-proposal-links">
        <Suspense fallback={<p role="status">Loading proposal links…</p>}><GitHubProposalLinks /></Suspense>
      </div>
      <p className="field-hint">GitHub submissions are public. Do not include private contact details, addresses, confidential material, or credentials.</p>
    </li>
    <li>
      <Heading>Share a learning resource</Heading>
      <p>Recommend a free course, talk, tutorial, or practical guide.</p>
      <Link href="/community/contribute/resources/submit" className="text-action">Submit a resource</Link>
    </li>
  </ul>
}
