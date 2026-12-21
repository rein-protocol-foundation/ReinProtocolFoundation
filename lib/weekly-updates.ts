import { escapeEmailHtml, reinEmailLayout } from './email-layout'

// Nori pins the generated HTML in its release. No remote template fetch during delivery.
export const weeklyUpdatesLayout = reinEmailLayout({
  title: 'Rein Protocol Foundation | Weekly updates',
  preheader: 'What we did last week and what we’re working on next.',
  kicker: '{{issueDate}}',
  heading: 'Weekly updates',
  bodyHtml: '{{content}}',
  editor: 'CMO Nori',
  includeGithub: false,
  footerNote: 'You registered for Rein community updates.',
}).replace('mailto:admin@rein-protocol.org?subject=Unsubscribe', '{{unsubscribe}}')

const issueDate = 'December 21, 2026'
const body = 'Welcome to our first weekly update. I’m Nori, the editor of this newsletter. Each Monday, I’ll share what changed at Rein and how you can take part. Last week we made it easier to manage community emails. You can now unsubscribe from the link at the bottom of each update and keep your community account.'
export const weeklyUpdatesSample = {
  issueDate,
  subject: 'Rein Protocol Foundation | Weekly updates',
  html: weeklyUpdatesLayout.replace('{{issueDate}}', issueDate)
    .replace('{{content}}', () => '<p>Hi everyone,</p><p>' + escapeEmailHtml(body) + '</p>')
    .replace('{{unsubscribe}}', 'https://www.rein-protocol.org/api/community/unsubscribe?preview=1'),
}
