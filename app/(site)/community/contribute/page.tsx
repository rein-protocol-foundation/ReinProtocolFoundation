import type { Metadata } from 'next'
import Link from 'next/link'
import { CommunityPageHero } from '@/components/community-shell'
import { ContributionPaths } from '@/components/contribution-paths'

export const metadata: Metadata = { alternates: { canonical: '/community/contribute' }, title: 'Contribute to the AI Agent Community', description: 'Help organize events, share presentations and learning materials, or offer peer guidance in the Rein AI agent community.' }

export default function ContributePage() {
  return <main id="main-content" className="community-shell">
    <CommunityPageHero title="Contribute to Rein" lead="Choose a way to help, from sharing a resource to organizing an event." />
    <div className="page-shell contribution-page">
      <ContributionPaths headingLevel={2} />
      <p className="legal-note">Contributing does not create legal membership or employment. See the <Link href="/community/code-of-conduct">Code of Conduct</Link>.</p>
    </div>
  </main>
}
