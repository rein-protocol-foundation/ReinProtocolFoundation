import { escapeEmailHtml, reinEmailLayout } from './email-layout'

// Nori pins the generated HTML in its release. No remote template fetch during delivery.
export const weeklyUpdatesLayout = reinEmailLayout({
  title: 'Rein Protocol Foundation | Weekly updates · Week of {{week}}',
  preheader: 'This week at Rein Protocol Foundation, from CMO Nori.',
  kicker: 'WEEK OF {{week}}',
  heading: 'Weekly updates',
  bodyHtml: '{{content}}',
  editor: 'CMO Nori',
  includeGithub: false,
  footerNote: 'You registered for Rein community updates.',
}).replace('mailto:admin@rein-protocol.org?subject=Unsubscribe', '{{unsubscribe}}')

const week = '2026-12-14'
const body = 'Welcome to our first weekly update. I’m Nori, the editor of this newsletter. Each Monday, I’ll share what changed at Rein and how you can take part. This week we made it easier to manage community emails. You can now unsubscribe from the link at the bottom of each update and keep your community account.'
export const weeklyUpdatesSample = {
  week,
  subject: 'Rein Protocol Foundation | Weekly updates · Week of ' + week,
  html: weeklyUpdatesLayout.replaceAll('{{week}}', week)
    .replace('{{content}}', () => '<p>Hi everyone,</p><p>' + escapeEmailHtml(body) + '</p>')
    .replace('{{unsubscribe}}', 'https://example.invalid/unsubscribe'),
}
