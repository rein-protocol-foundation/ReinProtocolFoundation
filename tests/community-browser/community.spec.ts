import { expect, test } from '@playwright/test'
import communityInvites from '../../lib/community-invites.json' with { type: 'json' }

test('register with email, reach Discord, and dismiss the dialog by keyboard', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Get email updates' }).click()
  const form = page.locator('.community-form--participant')
  await form.getByLabel(/^Email/).fill('member@example.invalid')
  await form.getByLabel(/^State/).selectOption('CA')
  await form.getByLabel(/^City/).fill('Oakland')
  await form.getByLabel(/community and activity messages/).check()
  await form.getByLabel(/Privacy Policy/).check()
  const submit = form.getByRole('button', { name: 'Get email updates' })
  await submit.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'You’re registered.' })
  await expect(dialog.getByRole('link', { name: /Discord/ })).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
})

test('community navigation fits and remains usable during a calendar outage', async ({ page }) => {
  await page.goto('/community')
  await expect(page.getByRole('link', { name: /Join our Discord/ })).toBeVisible()
  await expect(page.getByText('We couldn’t load upcoming events. Try again later.')).toBeVisible()
  const navigation = page.getByRole('navigation', { name: 'Community navigation' })
  for (const link of await navigation.getByRole('link').all()) {
    const box = await link.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
  }
  await navigation.getByRole('link', { name: 'Learn' }).click()
  await page.getByLabel('Language').selectOption('zh-CN')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await expect(page.getByRole('heading', { name: 'Example course' }).getByRole('link')).toHaveAttribute('href', 'https://example.org/zh')
  await expect(page.getByText(/Basic Python/)).toBeVisible()
  await page.getByLabel('Coding experience').selectOption('none')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await expect(page).toHaveURL(/language=zh-CN&coding=none/)
  await expect(page.getByText('No resources match this selection.')).toBeVisible()
})

test('the Lark invitation and its QR code are accessible on the community page', async ({ page }) => {
  await page.goto('/community')
  const invitation = page.getByRole('link', { name: 'Join Rein Community on Lark' })
  await expect(invitation).toBeVisible()
  await expect(invitation).toHaveAttribute('href', communityInvites.larkInviteUrl)
  const qrCode = page.getByRole('img', { name: 'Scan in the Lark mobile app to join Rein Community' })
  await expect(qrCode).toBeHidden()
  await page.getByText('Show Lark invitation QR code', { exact: true }).click()
  await expect(qrCode).toBeVisible()
  await expect(qrCode).toHaveJSProperty('naturalWidth', 1372)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
})

test('shared homepage registration link stays on the form after people load', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/#register')
  await page.getByRole('heading', { name: 'Zexin Li' }).waitFor({ state: 'attached' })
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('#register h2')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.community-form--participant input[name=email]')).toBeInViewport({ ratio: 1 })
})

test('direct community links stay below the sticky header after slow profiles load', async ({ page }) => {
  for (const section of ['people', 'register', 'contribute']) {
    await page.goto(`/community#${section}`)
    await expect(page.getByRole('heading', { name: 'Zexin Li' })).toBeAttached()
    await page.evaluate(() => document.fonts.ready)
    const target = page.locator(`#${section} h2`)
    await expect(target).toBeInViewport({ ratio: 1 })
    const [header, heading] = await Promise.all([
      page.locator('.site-header').boundingBox(),
      target.boundingBox(),
    ])
    expect(heading!.y).toBeGreaterThanOrEqual(header!.height)
  }
})
