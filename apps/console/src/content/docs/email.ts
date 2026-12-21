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
        'A key sends mail on the project\u0027s behalf. It is made in the project\u0027s Email screen, and it is shown once.',
        'The same key is used from a script, with the SMTP or the JMAP address the project shows.',
        'A send carries files with it — a report, a receipt, a logo — up to ten, ten megabytes each. One marked inline is referenced from the body by its content id, the way a mail client shows a logo inside the message instead of under it.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/email/emails
{
  "from": "hello@store.example.com",
  "to": "someone@example.com",
  "subject": "Your order",
  "html": "Thanks — the receipt is inside.",
  "attachments": [
    {
      "filename": "receipt.pdf",
      "content": "<base64 of the file>",
      "contentType": "application/pdf"
    },
    {
      "filename": "logo.png",
      "contentId": "logo",
      "content": "<base64 of the file>",
      "contentType": "image/png"
    }
  ]
}

# the answer — the message it queued, and its id to track it
{
  "id": "9b2f…",
  "status": "QUEUED",
  "to": ["someone@example.com"]
}`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The inline reference',
        body: 'A contentId on an attachment makes it inline: the body points at it with cid:logo. Without one it is a download, which is what the file under a receipt is.',
      },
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
          code: `# sending
POST   /api/v1/projects/:id/email/send          a send, attachments included
POST   /api/v1/projects/:id/email/emails         the same, Resend-shaped

# the send key
POST   /api/v1/projects/:id/email/api-keys
GET    /api/v1/projects/:id/email/api-keys
DELETE /api/v1/projects/:id/email/api-keys/:apiKeyId

# the domain's own
GET    /api/v1/projects/:id/email/status          the domain, and the state of its records
GET    /api/v1/projects/:id/email/messages        the messages that went out

# domains and their records
GET    /api/v1/projects/:id/email/domains
POST   /api/v1/projects/:id/email/domains
POST   /api/v1/projects/:id/email/domains/:domainId/verify
GET    /api/v1/projects/:id/email/domains/:domainId/brand
POST   /api/v1/projects/:id/email/domains/:domainId/activation/start
POST   /api/v1/projects/:id/email/domains/:domainId/activation/confirm

# mailboxes and aliases
GET    /api/v1/projects/:id/email/mailboxes
POST   /api/v1/projects/:id/email/mailboxes/:mailboxId/activate
GET    /api/v1/projects/:id/email/aliases`,
        },
      ],
      note: {
        kind: 'note',
        title: 'Two doors into the same pipeline',
        body: 'The Resend-shaped /emails is the one an integration written against Resend points at: it takes the Resend field names (the snake-case reply_to, the recipients in arrays), and the platform fans one call out, one message per recipient, up to a thousand. /send is the platform’s own shape, one recipient to a call. The one that goes in either door is the same: queued, delivered by the worker, and recorded.',
      },
    },
    {
      heading: 'The body of a send, and what comes back',
      code: [
        {
          label: 'The request and the answer, Resend-shaped',
          code: `POST /api/v1/projects/:id/email/emails        the door Resend points at
{
  "from": "Receipts <receipts@yourdomain>",
  "to": ["j@example.com"],
  "cc": ["ops@example.com"], "bcc": ["archive@example.com"],
  "subject": "Your receipt",
  "text": "…", "html": "<h1>Thanks</h1>",
  "reply_to": "help@yourdomain",
  "attachments": [
    { "filename": "receipt.pdf", "content": "<base64>", "contentType": "application/pdf" },
    { "filename": "logo.png", "content": "<base64>", "contentType": "image/png", "contentId": "logo" }
  ]
}
// the attachment that is inline is the one named by its content id, and the body
// is where it is shown:   <img src="cid:logo">
// the bytes may also be a URL the worker reaches: { "filename": "…", "contentUrl": "https://…" }

# the answer — one line for each of the recipients, and the ones that were not sent
{
  "data": [ { "id": "…", "to": "j@example.com", "subject": "Your receipt", "queuedAt": "…" } ],
  "rejected": [ { "to": "…", "reason": "…" } ]     // present only when a recipient was not sent
}`,
        },
        {
          label: 'The record of one send',
          code: `GET /api/v1/projects/:id/email/messages/:messageId     the message, by the id the answer gave
GET /api/v1/projects/:id/email/messages/:messageId/status    its delivery: the state, and the attempts that led to it`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The call may be remembered',
        body: 'A send that goes out with an idempotency-key header is the one that is not made twice: the same key and the same body get the recorded answer back, not a second send. The key is the caller’s own to choose.',
      },
    },
  ],
};
