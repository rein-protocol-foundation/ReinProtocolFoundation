import { CommunitySection } from '@/components/community-shell'
import { ParticipantForm } from '@/components/forms/participant-form'
import { githubOrganizationUrl } from '@/lib/github'
import { PeopleDirectory } from '@/components/people-directory'
import Link from 'next/link'
import { Suspense } from 'react'
import sanFrancisco from '@/src/assets/scenes/san-francisco.webp'
import santaClara from '@/src/assets/scenes/santa-clara.webp'
import stanford from '@/src/assets/scenes/stanford.webp'
import paloAlto from '@/src/assets/scenes/palo-alto.webp'
import losAngeles from '@/src/assets/scenes/los-angeles.webp'
import { ArticleHero, TextLink } from '@/components/primitives'

const audioAgentPaper = {
  title: 'A³: Adaptive Audio Agent Framework for Collaborative Edge Computing',
  url: 'https://arxiv.org/abs/2611.18064',
}

const fundPath = [
  { label: 'Accept', text: 'Only through verified channels and approved assets.' },
  { label: 'Safeguard', text: 'Segregated custody, policy limits and accountable signers.' },
  { label: 'Allocate', text: 'Under the proposed model, the DAO would vote on mission budgets and major grants. The Board would carry out approvals that require a formal Board act.' },
  { label: 'Publish', text: 'Transactions, decisions, expenses and outcomes.' },
]

const governanceActors = [
  { label: 'Human Board', role: 'Legal and fiduciary authority', text: 'Directors set legal and spending limits, oversee agents, and retain authority for formal Board acts, fiduciary decisions, and emergency intervention.' },
  { label: 'DAO', role: 'Proposed collective vote', text: 'Authenticated participants would vote through the DAO. Their result would count as one vote with the same weight as one director’s vote on delegated matters, including mission budgets, major grants, and organizational direction.' },
  { label: 'AI Agents', role: 'Operate by default', text: 'Under the proposed model, agents would handle research, planning, routine reporting, and program execution by default within approved policies and budgets.' },
]

const disclosureCadence = [
  ['As activity occurs', 'Wallets, material transactions, proposals and votes'],
  ['Monthly', 'Treasury movement, expenses, programs and Agent activity'],
  ['Quarterly', 'Budget, outcomes, risks, failures and control improvements'],
  ['Annual', 'Financial, governance, impact and filing record'],
]

export function InstitutionalHomePage() {
  return (
    <main id="main-content">
      <section className="home-hero" aria-labelledby="home-title">
        <div className="home-hero__art" aria-hidden="true"><img src={sanFrancisco.src} alt="" width="971" height="1619" fetchPriority="high" /></div>
        <div className="home-hero__content page-shell">
          <p className="eyebrow">A NONPROFIT ORGANIZATION FOR AI AGENT SAFETY</p>
          <h1 id="home-title">Making AI agents <span className="home-hero__accent">safe</span> <em>for <span className="home-hero__accent">people</span> and <span className="home-hero__accent">society</span>.</em></h1>
          <p className="home-hero__mission">We bring people together and support open-source projects and research to make AI agents safe, with a focus on transparency, observability, and policy controls.</p>
          <div className="home-hero__actions">
            <a className="primary-action" href="#register">Get email updates</a>
          </div>
        </div>
        <div className="home-hero__principles page-shell" aria-label="Founding principles"><span>Open participation</span><span>AI-native operations</span><span>Human accountable</span></div>
      </section>

      <section className="position-section" id="mission" aria-labelledby="position-title">
        <div className="page-shell position-grid">
          <p className="section-index" data-reveal>01 / Why agent safety</p>
          <div data-reveal><h2 id="position-title">Intelligence is becoming public power.</h2><p className="position-lead">Agents use tools, access systems, and carry out tasks. We support the research, open-source work, and shared knowledge that help people understand and oversee those actions.</p><TextLink href="/mission">Our approach to AI agent safety</TextLink></div>
          <div className="value-line" data-reveal>
            <div><strong>Benefit</strong><span>Help agents do useful work for people and communities.</span></div>
            <div><strong>Visibility</strong><span>Make agent actions understandable and inspectable.</span></div>
            <div><strong>Governance</strong><span>Set clear permissions and keep people responsible.</span></div>
          </div>
        </div>
      </section>

      <section className="work-section" id="programs" aria-labelledby="work-title">
        <div className="work-visual" aria-hidden="true" data-reveal><img className="deferred-image is-loaded" src={stanford.src} width="972" height="1619" alt="" loading="lazy" /><span>Knowledge bears duty</span></div>
        <div className="work-content" data-reveal>
          <h2 id="work-title">Open source and research.</h2>
          <div className="home-projects">
            <article>
              <h3><a href="https://nori.rein-protocol.org/">Nori</a></h3>
              <p>Nori is Rein’s open-source operations agent. It finds published learning resources on request and carries proposals through Board voting, with directors casting the votes.</p>
            </article>
            <article>
              <h3><a href={audioAgentPaper.url}>{audioAgentPaper.title}</a></h3>
              <p>November 2026 preprint by Zexin Li, Xueyi Zhang, Tao Ren, and Yiming Chen. The authors study how an audio agent can keep answering on-device when it loses its server connection.</p>
            </article>
          </div>
          <p><a className="text-action" href={githubOrganizationUrl}>Browse Rein’s repositories on GitHub</a></p>
          <TextLink href="/programs">Explore our programs</TextLink>
        </div>
      </section>

      <section className="stewardship-section" id="governance" aria-labelledby="stewardship-title">
        <div className="stewardship-art" aria-hidden="true"><img className="deferred-image is-loaded" src={paloAlto.src} width="971" height="1619" alt="" loading="lazy" /></div>
        <div className="page-shell stewardship-content">
          <div className="stewardship-heading" data-reveal><p className="section-index section-index--light">03 / An AI-native organization</p><h2 id="stewardship-title">AI agents help run Rein and advance agent safety.</h2><p>We use AI agents to support research, coordination, and operations. We also explore how they can help monitor other agents. People set limits, review consequential decisions, and remain responsible for the outcomes.</p></div>
          <div className="accountability-line" data-reveal><p><strong>Human Board</strong> carries legal accountability.</p><p><strong>DAO</strong> would participate through one collective vote under the proposed model.</p><p><strong>AI Agents</strong> execute within visible policy.</p></div>
          <p className="stewardship-support" id="giving" data-reveal>Our funding priorities are accessible events, shared learning, open-source projects, and safety research. Giving channels remain subject to legal and operational approval.</p>
        </div>
      </section>

      <CommunitySection id="register" title="Get email updates." lead="Get news about Rein’s research, resources, and community activities.">
        <ParticipantForm />
      </CommunitySection>

      <section className="community-section community-section--soft" aria-labelledby="home-community-title">
        <div className="page-shell">
          <div className="community-heading community-heading--simple"><div><h2 id="home-community-title">The Rein community</h2><p>Find events, meet the people behind Rein, or learn at your own pace.</p><div className="home-community-actions"><TextLink href="/community">Explore the community</TextLink><TextLink href="/community/learn">Browse learning resources</TextLink></div></div></div>
          <Suspense fallback={null}>
            <PeopleDirectory scope="staff" />
          </Suspense>
          <TextLink href="/community#people">View all people</TextLink>
        </div>
      </section>
    </main>
  )
}

function ArticleLayout({ summaryLabel, summary, children }: { summaryLabel: string; summary: string; children: React.ReactNode }) {
  return <section className="article-body"><div className="page-shell article-layout"><aside className="article-rail"><span>{summaryLabel}</span><p>{summary}</p></aside><article className="article-copy">{children}</article></div></section>
}

export function MissionPage() {
  return <main id="main-content"><ArticleHero eyebrow="Our mission" title="AI agent safety, with people accountable." lead="Rein supports AI agent development through community, open-source projects, and research into transparency, observability, and policy controls. We want people to benefit from agents they can understand and oversee." image={santaClara} imagePosition="50% 58%" caption="Institutional memory / Santa Clara" />
    <ArticleLayout summaryLabel="Our focus" summary="Support AI agent development and the people, research, and open infrastructure needed for safe use.">
      <p className="article-standfirst" data-reveal>AI agents connect language models to tools, software, and real tasks. That ability to act makes security, visibility, and oversight essential parts of their development.</p>
      <section id="constructive" data-reveal><p className="article-kicker">01 / Community and participation</p><h2>Help more people participate in AI agent development.</h2><p>Rein brings learners, researchers, and practitioners together to share knowledge and work on agent safety. Our role as a nonprofit includes supporting open-source projects, research, public discussion, and access to learning.</p><TextLink href="/community/learn">Browse learning resources</TextLink></section>
      <section id="protective" data-reveal><p className="article-kicker">02 / Security, visibility, and oversight</p><h2>Understand what agents do. Keep their actions accountable.</h2><p>Agent safety includes the systems around a language model: the harness that coordinates its work, the tools it can use, and the permissions it receives. We support work that makes those systems easier to inspect, test, and supervise.</p><p>Our areas of interest include monitoring agent behavior, detecting security threats and failures, explaining actions, and enabling human intervention. The long-term goal is to prevent serious harm to people and society as agents take on greater responsibilities.</p></section>
      <blockquote className="article-proposition" data-reveal>We believe AI agents can help monitor and supervise other agents, with people setting the rules and remaining accountable.</blockquote>
      <section id="practice" data-reveal><p className="article-kicker">03 / An AI-native organization</p><h2>Use agents to advance agent safety.</h2><p>We use AI agents to help operate and grow Rein. Applying them to research, coordination, and oversight also helps us understand the safety infrastructure an AI-native organization needs.</p><p>Our programs connect people through events and campus outreach, support AI researchers, and help open-source communities develop and maintain their projects.</p><TextLink href="/programs">Explore our programs</TextLink></section>
    </ArticleLayout>
  </main>
}

export function ProgramsPage() {
  return (
    <main id="main-content">
      <ArticleHero eyebrow="Our programs" title="Community, research, and open source."
        lead="Rein brings people together to learn about AI agents and plans to fund research, support open-source communities, and incubate projects within the Foundation."
        image={stanford} imagePosition="50% 58%" caption="Knowledge and duty / Stanford" />
      <section className="article-body">
        <div className="page-shell article-layout">
          <nav className="article-rail" aria-label="Programs on this page">
            <span>On this page</span>
            <p><a href="#community">Community</a><br /><a href="#research">Research</a><br /><a href="#open-source">Open source</a></p>
          </nav>
          <article className="article-copy">
            <section id="community" data-reveal>
              <h2>Community</h2>
              <p>Find meetups and talks, propose an event on your campus, or browse our <Link href="/community/learn">learning library</Link> for free courses and guides.</p>
              <TextLink href="/community">Join the community</TextLink>
            </section>
            <section id="research" data-reveal>
              <h2>Research</h2>
              <p>Rein plans to fund AI researchers, including PhD students, studying how to evaluate, monitor, and safely run AI agents.</p>
              <p>Rein’s Tao Ren coauthored the <a href={audioAgentPaper.url}>{audioAgentPaper.title}</a> preprint with researchers affiliated with Nanyang Technological University, the National University of Singapore, and ASUS Intelligent Cloud Services. The team designed and tested a way for audio agents to keep answering on the device during a network outage.</p>
            </section>
            <section id="open-source" data-reveal>
              <h2>Open source</h2>
              <p>Rein plans to support independent open-source communities that build tools for AI agents and to incubate projects within the Foundation.</p>
              <p><a href="https://nori.rein-protocol.org/">Nori</a> is Rein’s open-source operations agent. When a verified community member asks for a course or event, Nori can search the published catalog and return links directly. In the Board’s Slack workspace, Nori can collect proposals from authorized participants and record the results of votes cast by eligible directors.</p>
              <p>Rein plans to extend Nori’s role to setting up event spaces and sending reminders after approval. The proposed process leaves approval of funded events with the Board.</p>
              <TextLink href={githubOrganizationUrl}>Explore Rein’s projects on GitHub</TextLink>
            </section>
          </article>
        </div>
      </section>
    </main>
  )
}

export function GovernancePage() {
  return <main id="main-content"><ArticleHero eyebrow="Governance and stewardship" title="AI agents help run Rein. People remain responsible." lead="Rein’s proposed governance model gives agents responsibility for routine work, gives the community a role in major decisions, and keeps people legally accountable." image={paloAlto} imagePosition="50% 62%" caption="Shared systems / Palo Alto Baylands" />
    <ArticleLayout summaryLabel="Constitutional principle" summary="Automate operations wherever responsible; never automate away legal duty, human judgment or the ability to intervene.">
      <p className="article-standfirst" data-reveal>Rein is an AI-native organization. Agents help with research, coordination, and operations within defined permissions. People remain responsible for the mission, resources, and decisions that require human judgment.</p>
      <section data-reveal><p className="article-kicker">01 / Responsibility map</p><h2>Who decides, who acts, and who reviews.</h2><p>The following roles describe Rein’s founding model. Using agents to monitor other agents still requires clear authority and a path for human intervention.</p><p>Meet the <Link href="/community#people">people behind Rein</Link> and follow current work on <a href="https://nori.rein-protocol.org/">Nori</a> and in <a href={githubOrganizationUrl}>Rein’s public repositories</a>.</p><div className="actor-ledger">{governanceActors.map((actor, index) => <div key={actor.label}><span>0{index + 1}</span><div><strong>{actor.label}</strong><small>{actor.role}</small></div><p>{actor.text}</p></div>)}</div></section>
      <aside className="article-inset" data-reveal><p className="article-kicker">Governance vote architecture</p><h2>Community voice enters a legally accountable process.</h2><p>Each director would have one vote. The DAO result would join the director votes on decisions the Board can delegate. Where a formal Board vote is required, directors would consider the DAO result and record their own decision.</p></aside>
      <section data-reveal><p className="article-kicker">02 / Stewardship path</p><h2>How Rein would handle gifts</h2><ol className="article-process">{fundPath.map((step, index) => <li key={step.label}><span>0{index + 1}</span><div><strong>{step.label}</strong><p>{step.text}</p></div></li>)}</ol><p>Charitable assets remain Foundation property. They do not become donor property, Token-holder property or a private protocol treasury.</p></section>
      <section data-reveal><p className="article-kicker">03 / Planned disclosures</p><h2>Planned public reporting</h2><dl className="article-cadence">{disclosureCadence.map(([term, description]) => <div key={term}><dt>{term}</dt><dd>{description}</dd></div>)}</dl><TextLink href="/giving">Review the giving model</TextLink></section>
    </ArticleLayout>
  </main>
}

export function GivingPage() {
  return <main id="main-content"><ArticleHero eyebrow="Supporting the mission" title="Support AI agent safety." lead="Donations will fund AI agent safety research, support researchers and open-source projects, and expand free learning resources and public events." image={losAngeles} imagePosition="50% 100%" caption="Looking beyond / Los Angeles" />
    <ArticleLayout summaryLabel="Giving status" summary="Giving opens once Rein publishes verified channels and their terms.">
      <section data-reveal>
        <h2>Planned giving channels</h2>
        <dl className="giving-ledger">
          <div><dt>Bank and card payments</dt><dd>ACH, cards, and wire transfers through approved providers.</dd></div>
          <div><dt>Digital assets</dt><dd>BTC, ETH, BNB, and selected stablecoins on approved networks.</dd></div>
          <div><dt>Other digital assets</dt><dd>Exchange-issued tokens, meme coins, and other assets would be reviewed individually.</dd></div>
        </dl>
        <p>Rein will publish fees, custody details, and receipt terms for each approved channel.</p>
      </section>
      <aside className="article-inset" data-reveal><p className="article-kicker">Accounting rule</p><h2>Rein will report donation revenue and subsequent gains or losses separately.</h2><div className="receipt-steps"><p><span>At receipt</span>Record quantity, chain, timestamp and defensible fair value.</p><p><span>After receipt</span>Report appreciation or loss separately from donation revenue.</p><p><span>For the donor</span>Describe donated property on the receipt and leave tax valuation to the donor.</p></div></aside>
      <section data-reveal><p className="article-kicker">02 / Operational controls</p><h2>Controls Rein will use when giving opens</h2><ol className="article-process"><li><span>01</span><strong>Legal authority and Board oversight</strong></li><li><span>02</span><strong>Custody and signer controls</strong></li><li><span>03</span><strong>Gift acceptance and screening</strong></li><li><span>04</span><strong>Accounting and receipts</strong></li><li><span>05</span><strong>Public addresses and reporting</strong></li></ol><TextLink href="/governance">See the stewardship model</TextLink></section>
    </ArticleLayout>
  </main>
}
