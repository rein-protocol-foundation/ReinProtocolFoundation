import { expect, test } from '@playwright/test'

const institutionalRoutes = [
  { path: '/', heading: 'Making AI agents safe for people and society.', title: 'AI Agent Safety — Rein Protocol Foundation' },
  { path: '/mission', heading: 'Rein uses AI agents to make AI agents safe.', title: 'Our Mission: AI Agent Safety' },
  { path: '/programs', heading: 'Community, research, and open source.', title: 'Community, Research, and Open Source Programs' },
  { path: '/governance', heading: 'Nori runs Rein’s operations inside limits the Board sets.', title: 'Governance and Stewardship' },
  { path: '/giving', heading: 'Support AI agent safety.', title: 'Giving' },
] as const

test.describe('institutional site', () => {
  for (const route of institutionalRoutes) {
    test(`${route.path} keeps its public route and metadata`, async ({ page }) => {
      await page.goto(route.path)
      await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible()
      await expect(page).toHaveTitle(new RegExp(route.title))
      await expect(page.locator('main#main-content')).toBeVisible()
    })
  }

  test('programs link to community resources, research and open-source projects', async ({ page }) => {
    await page.goto('/programs')
    await expect(page.locator('#community a[href="/community/learn"]')).toBeVisible()
    await expect(page.locator('#research a')).toHaveAttribute('href', 'https://arxiv.org/abs/2611.18064')
    await expect(page.locator('#open-source a').first()).toHaveAttribute('href', 'https://nori.rein-protocol.org/')
    await expect(page.locator('#open-source a').last()).toHaveAttribute('href', 'https://github.com/rein-protocol-foundation')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })

  test('home hero communicates the nonprofit mission and work', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.home-hero .eyebrow')).toHaveText('A NONPROFIT ORGANIZATION FOR AI AGENT SAFETY')
    await expect(page.locator('#home-title')).toHaveText('Making AI agents safe for people and society.')
    await expect(page.locator('#home-title .home-hero__accent')).toHaveText(['safe', 'people', 'society'])
    await expect(page.locator('.home-hero__mission')).toHaveText('We bring people together and support open-source projects and research to make AI agents safe, with a focus on transparency, observability, and policy controls.')
    await expect(page.locator('.home-hero__principles span')).toHaveText(['Open participation', 'AI-native operations', 'Runtime-safe agents'])
    await expect(page.locator('#position-title')).toHaveText('Intelligence is becoming public power.')
    await expect(page.locator('.value-line strong')).toHaveText(['Benefit', 'Visibility', 'Governance'])
    await expect(page.locator('.value-line span')).toHaveText([
      'Help agents do useful work for people and communities.',
      'Make agent actions understandable and inspectable.',
      'Set permissions and limits that hold at runtime.',
    ])
    await expect(page.locator('#stewardship-title')).toHaveText('AI agents help run Rein and advance agent safety.')
  })

  test('page titles inherit the shared leading token', async ({ page }) => {
    for (const path of ['/', '/mission', '/community']) {
      await page.goto(path)
      const heading = page.getByRole('heading', { level: 1 })
      await expect(heading).toBeVisible()

      const metrics = await heading.evaluate(element => {
        const style = getComputedStyle(element)
        return {
          leading: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
          token: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--type-page-title-leading')),
        }
      })
      expect(metrics.token).toBeGreaterThanOrEqual(1.1)
      expect(metrics.leading).toBeCloseTo(metrics.token, 4)

      const updatedLeading = metrics.token + 0.15
      await page.evaluate(value => {
        document.documentElement.style.setProperty('--type-page-title-leading', String(value))
      }, updatedLeading)
      await expect.poll(() => heading.evaluate(element => {
        const style = getComputedStyle(element)
        return parseFloat(style.lineHeight) / parseFloat(style.fontSize)
      })).toBeCloseTo(updatedLeading, 4)
    }
  })

  test('public pages describe donations and governance without digital-asset channels', async ({ page }) => {
    for (const path of ['/', '/governance', '/giving']) {
      await page.goto(path)
      await expect(page.locator('main')).not.toContainText(/\b(DAO|BTC|ETH|BNB|stablecoins?|wallets?|tokens?|blockchain|on-chain|meme coins?)\b/i)
    }
    await page.goto('/giving')
    await expect(page.locator('.giving-ledger dt')).toHaveText(['Bank transfers', 'Card payments'])
    await expect(page.locator('#discuss-a-gift a')).toHaveAttribute('href', 'mailto:admin@rein-protocol.org')
    await expect(page.locator('main form')).toHaveCount(0)
  })

  test('home remains Mission-first while exposing Community', async ({ page }) => {
    await page.goto('/')
    for (const path of ['/mission', '/programs', '/community/learn', '/community']) {
      await expect(page.locator(`main a[href="${path}"]`)).toBeVisible()
    }
    await expect(page.getByRole('link', { name: 'Nori', exact: true })).toHaveAttribute('href', 'https://nori.rein-protocol.org/')
    await page.getByRole('link', { name: 'Get email updates' }).click()
    await expect(page.getByRole('textbox', { name: /^Email/ })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'The Rein community' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Explore the community' })).toHaveAttribute('href', '/community')
    await expect(page.locator('.stewardship-support')).toContainText('Our funding priorities are safety research')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expect(page.getByText(/not active|not ready|pre-launch|in formation/i)).toHaveCount(0)
  })

  test('mobile navigation opens, closes, and preserves route links', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')

    const toggle = page.locator('.menu-toggle')
    await toggle.click()
    await expect(page.getByLabel('Primary navigation').getByRole('link', { name: 'Community', exact: true })).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')

    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape')
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Get email updates' })).toBeFocused()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  test('Community has its own landscape artwork', async ({ page }) => {
    await page.goto('/community')
    const communityImage = page.locator('.community-hero__figure img')
    await expect(communityImage).toHaveAttribute('src', /community-convergence/)
    const source = await communityImage.getAttribute('src')
    const dimensions = await communityImage.evaluate((image: HTMLImageElement) => ({
      width: image.naturalWidth,
      height: image.naturalHeight,
    }))
    expect(dimensions.width / dimensions.height).toBeCloseTo(5 / 3, 1)

    await page.goto('/governance')
    await expect(page.locator('.article-hero__figure img')).not.toHaveAttribute('src', source!)
  })

  test('keyboard users reach the skip link first', async ({ page }) => {
    await page.goto('/community')
    await page.getByRole('navigation', { name: 'Community navigation' }).waitFor()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused()
  })
})
