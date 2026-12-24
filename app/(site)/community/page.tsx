import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import communityConvergence from '@/src/assets/scenes/community-convergence.webp'
import communityConvergence720 from '@/src/assets/scenes/community-convergence-720.webp'
import communityConvergence1120 from '@/src/assets/scenes/community-convergence-1120.webp'
import { CommunitySection } from '@/components/community-shell'
import { DiscordInvitation } from '@/components/discord-invitation'
import { ContributionPaths } from '@/components/contribution-paths'
import { ParticipantForm } from '@/components/forms/participant-form'
import { PeopleDirectory } from '@/components/people-directory'
import { larkInviteUrl } from '@/lib/community-invites.json'
import { getNextPublishedSession } from '@/lib/community/data'
import type { PeopleQuery } from '@/lib/people/directory'

export const metadata: Metadata = { alternates: { canonical: '/community' }, title: 'AI Agent Community', description: 'Connect with people working with AI agents on Discord and Lark, find events and learning resources, and share your work.' }
export const maxDuration = 60

async function NextEvent() {
  const result = await getNextPublishedSession()
  if (result.status === 'unavailable') return <p>We couldn’t load upcoming events. Try again later.</p>
  if (result.status === 'empty') return <p>No upcoming events are listed. <a href="#register">Get email updates</a> for new dates.</p>

  const { event, starts_at } = result.session
  const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: event.timezone }).format(new Date(starts_at))
  return (
    <div className="community-next-event__details">
      <h4><Link href={`/community/gather/${event.slug}`}>{event.title}</Link></h4>
      <p><time dateTime={starts_at}>{date}</time> · {event.timezone}</p>
    </div>
  )
}

async function CommunityPeople({ searchParams }: { searchParams: Promise<PeopleQuery> }) {
  return <PeopleDirectory query={await searchParams} />
}

export default function CommunityPage({ searchParams }: { searchParams: Promise<PeopleQuery> }) {
  return <main id="main-content" className="community-shell">
    <header className="community-hero" aria-labelledby="community-title">
      <div className="page-shell community-hero__grid">
        <div className="community-hero__content">
          <h1 id="community-title">The Rein community</h1>
          <p className="community-hero__lead">Meet people working with AI agents. Ask questions, share your projects, and get feedback on Discord or Lark.</p>
          <DiscordInvitation />
          <a className="quiet-action community-lark-link" href={larkInviteUrl}>Join Rein Community on Lark <span aria-hidden="true">↗</span></a>
          <details className="community-lark-qr">
            <summary>Show Lark invitation QR code</summary>
            <img src="/community/rein-lark-qr.png" alt="Scan in the Lark mobile app to join Rein Community" width={1372} height={1456} loading="lazy" />
          </details>
        </div>
        <figure className="community-hero__figure">
          <img
            src={communityConvergence.src}
            srcSet={`${communityConvergence720.src} 720w, ${communityConvergence1120.src} 1120w, ${communityConvergence.src} 1619w`}
            sizes="(min-width: 93rem) 45rem, (min-width: 64rem) 53vw, (min-width: 48rem) calc(100vw - 3rem), calc(100vw - 1.5rem)"
            alt=""
            width={communityConvergence.width}
            height={communityConvergence.height}
            fetchPriority="high"
          />
        </figure>
      </div>
    </header>

    <CommunitySection title="Events and learning" id="program" tone="soft"
      lead="Over the next few months, we plan to organize local meetups, online project talks, and peer discussions about careers working with AI agents.">
      <div className="community-activities">
        <div>
          <h3>Upcoming events</h3>
          <div className="community-next-event">
            <Suspense fallback={<p role="status">Checking for upcoming events…</p>}><NextEvent /></Suspense>
          </div>
        </div>
        <div>
          <h3>Learn at your own pace</h3>
          <p>Find free courses and guides by language and coding experience.</p>
          <Link href="/community/learn" className="text-action">Browse learning resources</Link>
        </div>
      </div>
    </CommunitySection>

    <CommunitySection title="People behind the work" id="people">
      <Suspense fallback={<p role="status">Loading profiles…</p>}><CommunityPeople searchParams={searchParams} /></Suspense>
    </CommunitySection>

    <CommunitySection title="Email updates" lead="Get news about events, learning resources, and ways to contribute." id="register" tone="soft">
      <ParticipantForm />
    </CommunitySection>

    <CommunitySection title="Contribute" id="contribute">
      <p className="community-contribution-context">Public activities are open to everyone. Apply as a Contributor if you want to take on ongoing responsibilities.</p>
      <ContributionPaths />
    </CommunitySection>
  </main>
}
