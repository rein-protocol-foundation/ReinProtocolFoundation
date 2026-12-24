import { expect, test } from '@playwright/test'
import {
  communityNavigation,
  communityNavigationLabels,
  expectHeadingBelowStickyHeader,
} from './support/community'

test.describe('Community overview and navigation', () => {
  test('heading and stable contribution actions are present before stream scripts run', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, javaScriptEnabled: false })
    try {
      const page = await context.newPage()
      await page.goto('/community')
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('The Rein community')
      await expect(page.getByRole('main').getByRole('link', { name: /Join our Discord server/ })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Apply privately', exact: true })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Submit a resource', exact: true })).toBeVisible()
      await expect(page.getByRole('banner').locator('[aria-current="page"]')).toHaveCount(1)
    } finally {
      await context.close()
    }
  })

  test('overview presents every participation path without launch-state copy', async ({ page }) => {
    await page.goto('/community')
    await expect(page.getByRole('heading', { level: 1, name: 'The Rein community' })).toBeVisible()
    for (const heading of [
      'Events and learning',
      'People behind the work',
      'Email updates',
      'Contribute',
    ]) await expect(page.getByRole('heading', { name: heading })).toBeVisible()

    await expect(page.getByText(/being prepared|being planned|not open yet|check back soon/i)).toHaveCount(0)
    await expect(page.locator('.member-measure')).toHaveCount(0)
  })

  test('header submenu links directly to community tasks', async ({ page }) => {
    await page.goto('/community/contribute/apply')
    const navigation = communityNavigation(page)

    for (const label of communityNavigationLabels) {
      await expect(navigation.getByRole('link', { name: label, exact: true })).toBeVisible()
    }
    for (const retiredLabel of ['Gather', 'Apply', 'Submit resource', 'Code of Conduct']) {
      await expect(navigation.getByRole('link', { name: retiredLabel, exact: true })).toHaveCount(0)
    }
    await expect(navigation.getByRole('link', { name: 'Contribute' })).toHaveAttribute('aria-current', 'location')
  })

  for (const item of [
    { label: 'Events', hash: '#program', heading: 'Events and learning' },
    { label: 'People', hash: '#people', heading: 'People behind the work' },
    { label: 'Email updates', hash: '#register', heading: 'Email updates' },
    { label: 'Contribute', hash: '#contribute', heading: 'Contribute' },
  ] as const) {
    test(`${item.label} selects its section without hiding the heading`, async ({ page }) => {
      await page.goto('/community')
      const link = communityNavigation(page).getByRole('link', { name: item.label, exact: true })
      await link.click()

      await expect(page).toHaveURL(new RegExp(`${item.hash}$`))
      await expect(link).toHaveAttribute('aria-current', 'location')
      await expectHeadingBelowStickyHeader(page, item.heading)
    })
  }

  for (const redirect of [
    { path: '/community/gather', hash: '#program', heading: 'Events and learning' },
    { path: '/community/people', hash: '#people', heading: 'People behind the work' },
  ] as const) {
    test(`${redirect.path} preserves its URL through a section redirect`, async ({ page }) => {
      await page.goto(redirect.path)
      await expect(page).toHaveURL(new RegExp(`/community${redirect.hash}$`))
      await expect(page.getByRole('heading', { name: redirect.heading })).toBeVisible()
    })
  }
})

test.describe('Community learning resources', () => {
  test('overview links to the learning catalog without loading its resources', async ({ page }) => {
    await page.goto('/community')
    const catalogLink = page.getByRole('main').getByRole('link', { name: 'Browse learning resources', exact: true })
    await expect(catalogLink).toHaveAttribute('href', '/community/learn')
    await expect(page.locator('.resource-card')).toHaveCount(0)
    await catalogLink.click()
    await expect(page).toHaveURL(/\/community\/learn$/)
  })

  test('catalog provides bounded pages and navigation back to the community', async ({ page }) => {
    await page.goto('/community/learn')
    await expect(page).toHaveURL(/\/community\/learn$/)
    await expect(page.getByRole('heading', { level: 1, name: 'AI agent learning resources.' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Submit a learning resource' })).toHaveAttribute('href', '/community/contribute/resources/submit')
    await expect(page.getByRole('link', { name: 'Back to community', exact: true })).toHaveAttribute('href', '/community#program')
    await expect(page.getByLabel('Loading learning resources', { exact: true })).toHaveCount(0)

    const catalogCount = await page.locator('.resource-card').count()
    expect(catalogCount).toBeLessThanOrEqual(12)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    const pagination = page.getByRole('navigation', { name: 'Learning resource pages' })
    const nextPage = pagination.getByRole('link', { name: 'Next page', exact: true })
    if (await nextPage.count()) {
      const firstResourceTitle = await page.locator('.resource-card h3').first().innerText()
      await expect(pagination.getByText('Page 1', { exact: true })).toBeVisible()
      await expect(nextPage).toHaveAttribute('href', '/community/learn?page=2')
      await nextPage.click()
      await expect(page).toHaveURL(/\/community\/learn\?page=2$/)
      await expect(page.getByLabel('Loading learning resources', { exact: true })).toHaveCount(0)
      await expect(pagination.getByText('Page 2', { exact: true })).toBeVisible()
      expect(await page.locator('.resource-card').count()).toBeLessThanOrEqual(12)
      await expect(page.locator('.resource-card h3').first()).not.toHaveText(firstResourceTitle)

      const previousPage = pagination.getByRole('link', { name: 'Previous page', exact: true })
      await previousPage.click()
      await expect(page).toHaveURL(/\/community\/learn(?:\?page=1)?$/)
      await expect(page.getByLabel('Loading learning resources', { exact: true })).toHaveCount(0)
      await expect(pagination.getByText('Page 1', { exact: true })).toBeVisible()
    }
  })
})

test.describe('Community contribution and policies', () => {
  test('contribution actions appear once, after the community introduction', async ({ page }) => {
    await page.goto('/community')
    await expect(page.locator('.community-hero').getByRole('link', { name: /Join our Discord server/ })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Submit a resource', exact: true })).toHaveCount(1)
    await expect(page.getByRole('link', { name: 'Event proposal', exact: true })).toHaveCount(1)
    await expect(page.getByRole('link', { name: 'Apply privately', exact: true })).toHaveCount(1)
    await expect(page.locator('#contribute + .community-contribution-context')).toContainText('Public activities are open to everyone')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('Contribute offers private, GitHub, and learning-resource paths', async ({ page }) => {
    await page.goto('/community/contribute')
    await expect(page.getByRole('link', { name: 'Apply privately' })).toHaveAttribute('href', '/community/contribute/apply')
    await expect(page.getByRole('link', { name: 'Submit a resource' })).toHaveAttribute('href', '/community/contribute/resources/submit')
    for (const label of ['Event proposal', 'Campus volunteer', 'Technical contribution']) {
      await expect(page.getByRole('link', { name: new RegExp(label) })).toHaveAttribute('href', /github\.com/)
    }
    await expect(page.getByText(/^GitHub submissions are public/)).toContainText('Do not include private contact details')
  })

  test('Code of Conduct publishes concrete safety boundaries', async ({ page }) => {
    await page.goto('/community/code-of-conduct')
    await expect(page.getByRole('heading', { level: 1, name: 'Code of Conduct' })).toBeVisible()
    await expect(page.getByText(/Explicit threats or encouragement of violence/)).toBeVisible()
    await expect(page.getByText(/Ordinary disagreement, criticism of the Mission/)).toBeVisible()
  })

  test('Privacy Policy documents collection, AI processing, and retention', async ({ page }) => {
    await page.goto('/privacy')
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
    await expect(page.getByText(/IP address/).first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'AI-assisted processing' })).toBeVisible()
    await expect(page.getByText(/deleted within seven days/)).toBeVisible()
  })

  test('verification result handles success and invalid links', async ({ page }) => {
    await page.goto('/community/contribute/apply/verified?status=success')
    await expect(page.getByRole('heading', { name: 'Your email is verified.' })).toBeVisible()

    await page.goto('/community/contribute/apply/verified?status=invalid')
    await expect(page.getByRole('heading', { name: 'This verification link is not valid.' })).toBeVisible()
  })
})
