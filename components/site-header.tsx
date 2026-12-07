'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { FoundationMark } from '@/components/icons'

const links = [
  ['/', 'Home'],
  ['/mission', 'Mission'],
  ['/programs', 'Programs'],
  ['/governance', 'Governance'],
  ['/community', 'Community'],
  ['/giving', 'Giving'],
] as const

const communityLinks = [
  ['/community', 'Overview'],
  ['/community#program', 'Events'],
  ['/community/learn', 'Learn'],
  ['/community#people', 'People'],
  ['/community#register', 'Email updates'],
  ['/community#contribute', 'Contribute'],
] as const

function currentCommunityLink(pathname: string, hash: string) {
  if (pathname === '/community/learn') return pathname
  if (pathname.startsWith('/community/contribute')) return '/community#contribute'
  if (pathname.startsWith('/community/gather/')) return '/community#program'
  if (pathname !== '/community') return null
  if (hash === '#learn' || hash === '#gather') return '/community#program'
  return communityLinks.find(([href]) => href === pathname + hash)?.[0] ?? pathname
}

export function SiteHeader() {
  const pathname = usePathname()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [communityHash, setCommunityHash] = useState('')
  const communityNavigationRef = useRef<HTMLElement>(null)
  const inCommunity = pathname === '/community' || pathname.startsWith('/community/')
  const activeCommunityHref = currentCommunityLink(pathname, communityHash)

  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  useEffect(() => {
    const syncCommunityHash = () => setCommunityHash(window.location.hash)
    const syncCommunityLink = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>('a[href]')
      if (!link) return
      const destination = new URL(link.href)
      if (destination.pathname === '/community') setCommunityHash(destination.hash)
    }

    syncCommunityHash()
    window.addEventListener('hashchange', syncCommunityHash)
    window.addEventListener('popstate', syncCommunityHash)
    document.addEventListener('click', syncCommunityLink)
    return () => {
      window.removeEventListener('hashchange', syncCommunityHash)
      window.removeEventListener('popstate', syncCommunityHash)
      document.removeEventListener('click', syncCommunityLink)
    }
  }, [pathname])

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && menuOpen) {
        setMenuOpen(false)
        toggleRef.current?.focus()
      }
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [menuOpen])

  useEffect(() => {
    if (pathname === '/community' && communityHash) {
      const targetId = communityHash === '#learn' || communityHash === '#gather'
        ? 'program'
        : communityHash.slice(1)
      window.requestAnimationFrame(() => document.getElementById(targetId)?.scrollIntoView({ block: 'start', behavior: 'instant' }))
    }

    const navigation = communityNavigationRef.current
    const activeLink = navigation?.querySelector<HTMLElement>('a.is-active')
    if (!navigation || !activeLink) return
    window.requestAnimationFrame(() => {
      const navigationBounds = navigation.getBoundingClientRect()
      const linkBounds = activeLink.getBoundingClientRect()
      if (linkBounds.left < navigationBounds.left || linkBounds.right > navigationBounds.right) {
        navigation.scrollTo({
          left: navigation.scrollLeft + linkBounds.left - navigationBounds.left - (navigationBounds.width - linkBounds.width) / 2,
        })
      }
    })
  }, [activeCommunityHref, communityHash, pathname])

  return (
    <header className={inCommunity ? "site-header site-header--community" : "site-header"}>
      <div className="nav-shell">
        <Link href="/" prefetch={false} className="wordmark">
          <FoundationMark />
          <span>Rein Protocol<small>Foundation</small></span>
        </Link>
        <button
          ref={toggleRef}
          className="menu-toggle"
          type="button"
          aria-expanded={menuOpen}
          aria-controls="primary-navigation"
          aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span />
          <span />
        </button>
        <nav id="primary-navigation" className={`primary-navigation ${menuOpen ? 'is-open' : ''}`} aria-label="Primary navigation">
          {links.map(([href, label]) => {
            const current = href === '/' ? pathname === '/' : pathname.startsWith(href)
            const exact = pathname === href
            return <Link key={href} href={href} prefetch={false} onClick={() => setMenuOpen(false)} className={current ? 'is-active' : undefined} aria-current={current && !inCommunity ? (exact ? 'page' : 'location') : undefined}>{label}</Link>
          })}
        </nav>
      </div>
      {inCommunity ? (
        <nav ref={communityNavigationRef} className="community-navigation" aria-label="Community navigation">
          <div className="page-shell community-navigation__inner">
            {communityLinks.map(([href, label]) => {
              const current = activeCommunityHref === href
              return <Link key={href} href={href} prefetch={false} className={current ? 'is-active' : undefined} aria-current={current ? (href.includes('#') ? 'location' : 'page') : undefined}>{label}</Link>
            })}
          </div>
        </nav>
      ) : null}
    </header>
  )
}
