import type { DocPage } from './types';

export const email: DocPage = {
  slug: 'email',
  title: 'Email',
  description:
    'Mail on your own domain — domains, records, mailboxes, aliases and sending.',
  group: 'Build',
  blocks: [
    {
      paragraphs: [
        'The mail server is behind all of this and is never named. The project has domains, mailboxes and aliases, and that is the whole of it.',
      ],
    },
    {
      heading: 'The first domain',
      paragraphs: [
        'Adding a mail domain answers with the records to set: a TXT record that proves you own the domain, and an MX record that routes the mail.',
        'Set them, and then check the records. The domain goes from pending to verified when they are right.',
      ],
      table: {
        head: ['Record', 'What it is for'],
        rows: [
          ['TXT', 'Proves you own the domain'],
          ['MX', 'Routes the mail to the platform'],
          ['SPF', 'Says which servers may send for the domain'],
          ['DKIM', 'Signs the messages, so they are not forged'],
          ['DMARC', 'Says what to do when a message fails'],
        ],
      },
      note: {
        kind: 'note',
        title: 'The platform can write them for you',
        body: 'Connect the account that holds the domain — a Cloudflare API token — and the platform writes the records itself. See Domains.',
      },
    },
    {
      heading: 'Mailboxes',
      paragraphs: [
        'A mailbox is an address the mail arrives at, and a place it is read. It belongs to a domain, so the domain comes first.',
        'The password is the mailbox’s credential — not the platform account’s, not the domain’s, not the server’s. The person may bring their own, or let the platform generate one; either way it is shown exactly once, and the platform keeps no readable copy.',
        '“Created” and “ready” are different: after the mailbox is made, the platform asks the mail server the question only the server can answer — does that password actually sign in? Webmail is ready when that check has confirmed it. The setup screen shows the three steps as three separate states, and says which of them is true.',
        'When the mailbox is made for someone else, the screen asks for their personal email and can send the account’s setup instructions there — the address, the webmail door, and how to sign in. The instructions never carry the password; the password is the one-time secret shown on the screen that made it, and the holder is told to set their own from the webmail. A delivery that did not go through is said so, and the instructions can be sent again from the mailbox’s row.',
        'A password change is the same contract: the new one — theirs or generated — is set on the mail server, and the server confirms it signs in before the screen says so.',
      ],
    },
    {
      heading: 'Aliases',
      paragraphs: [
        'An alias is an address that forwards somewhere else: to a mailbox, to another address, or to a webhook. It is how a project answers at an address it does not read.',
        'Removing an alias removes the forwarding address only. The mailbox it forwards to — and the mail already there — are untouched; the confirmation says exactly that.',
      ],
    },
    {
      heading: 'Sending',
      paragraphs: [
        'A key sends mail on the project’s behalf. It is made in the project’s Email screen, and it is shown once.',
        'The same key is used from a script, with the SMTP or the JMAP address the project shows.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/email/send
{
  "from": "hello@store.example.com",
  "to": "someone@example.com",
  "subject": "Your order",
  "text": "It is on its way."
}`,
        },
      ],
    },
    {
      heading: 'Deliverability',
      paragraphs: [
        'The platform counts what it sent and what happened to it: delivered, opened, clicked, bounced.',
        'A message that bounces is a message that did not arrive. The count is how you find out.',
      ],
    },
    {
      heading: 'The API',
      code: [
        {
          label: 'The endpoints',
          code: `GET  /api/v1/projects/:id/email/status
GET  /api/v1/projects/:id/email/domains
POST /api/v1/projects/:id/email/domains
POST /api/v1/projects/:id/email/domains/:domainId/verify
GET  /api/v1/projects/:id/email/mailboxes
GET  /api/v1/projects/:id/email/aliases
GET  /api/v1/projects/:id/email/messages`,
        },
      ],
    },
  ],
};
