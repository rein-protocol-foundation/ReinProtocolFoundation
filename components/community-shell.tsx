import type { ReactNode } from 'react'

export function CommunityPageHero({ eyebrow, title, lead }: { eyebrow?: string; title: string; lead: string }) {
  return <header className="community-page-hero"><div className="page-shell community-page-hero__inner">{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1><p className="community-page-hero__lead">{lead}</p></div></header>
}

export function CommunitySection({ eyebrow, title, lead, children, tone = 'light', id }: { eyebrow?: string; title: string; lead?: string; children: ReactNode; tone?: 'light' | 'soft' | 'ink'; id?: string }) {
  return <section className={`community-section ${tone === 'soft' ? 'community-section--soft' : ''} ${tone === 'ink' ? 'community-section--ink' : ''}`}><div className="page-shell"><div className={eyebrow ? "community-heading" : "community-heading community-heading--simple"} id={id}>{eyebrow && <p className="section-index">{eyebrow}</p>}<div><h2>{title}</h2>{lead ? <p>{lead}</p> : null}</div></div>{children}</div></section>
}
