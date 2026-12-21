import type { DocPage } from './types';

export const domains: DocPage = {
  slug: 'domains',
  title: 'Domains & TLS',
  description: 'Where the project answers, and the DNS that makes it answer.',
  group: 'Build',
  blocks: [
    {
      paragraphs: [
        'A domain is where a deployment answers. The platform holds the certificate, renews it, and checks that the domain still points at it — and it keeps a record of the checking, so a domain that stops working is not found, it is reported, with the piece that is wrong named.',
      ],
    },
    {
      heading: 'Two ways to point a domain',
      list: [
        'By hand — the platform shows the records, with their status, and you set them at your registrar.',
        'By the platform — you connect the account that holds the domain, and the platform finds the zone, writes the records and checks them, and what it has just written shows as live at once, without waiting for the world to hear about it.',
      ],
      note: {
        kind: 'note',
        title: 'Which way is the one you have',
        body: 'The platform reads the domain’s nameservers and says which provider holds it, and the one the provider suggests. By the platform is the way for a domain whose nameservers are the connected account’s; by hand is the way for every other provider, and it is a way that can only ask, not write — a record that has not yet reached the world reads “can tell yet”, not “missing”.',
      },
    },
    {
      heading: 'Connecting your DNS account',
      paragraphs: [
        'A Cloudflare token is the connection, by the raw token or by the sign-in the platform brokers for you. It needs to read the zones and write the records, and it is checked before it is kept — a token that cannot read is refused, so the connection never pretends.',
        'It is stored encrypted and is only used for this project’s domains. Taking the connection away leaves the domains and the records it wrote; it is the writer that goes, not the writing.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/domains/connect-cloudflare     { "apiToken": "…" } — checked before kept
GET  /api/v1/projects/:id/domains/connect-cloudflare/oauth    the sign-in address, with its guard against a borrowed one
GET  /api/v1/projects/:id/domains/connect-cloudflare/zones    the zones the account can see
GET  /api/v1/projects/:id/domains/connection                  the connection, or the saying of its absence
DELETE /api/v1/projects/:id/domains/connection`,
        },
      ],
      note: {
        kind: 'note',
        title: 'When the domain is not in the account',
        body: 'The platform says so plainly — the zone is not in the connected account — rather than reporting a failure and leaving you guessing.',
      },
    },
    {
      heading: 'The road to “active”',
      paragraphs: [
        'A domain is made, and it is not yet answering. It answers through a road with a check at each step: the proof that it is yours, the records reaching the world, the routing to the deployment, and the certificate at the end of it. Each step is a status on the domain, and the status says the step you are at.',
        'The verify walks the road as far as the certificate and stops there: the certificate is still on its way. It is the platform’s reconciliation — the thing that keeps checking the domains — that sees the certificate live and is the one that moves the domain to active. A domain that was just verified can honestly read tls_pending, and it is not yet the one that is answering.',
      ],
      table: {
        head: ['Status', 'The step it is at'],
        rows: [
          ['pending', 'Made. The road not yet started, or the proof of it not yet read'],
          ['ownership_pending', 'The proof that it is yours, not yet read'],
          ['validating', 'The records read: reaching the world, then routing'],
          ['tls_pending', 'The checks are done; the certificate is on the way'],
          ['active', 'The watching has seen the certificate live. The domain is answering'],
          ['broken', 'It was answering, and is not now. The watch says which piece'],
          ['failed', 'The checking found the road closed, and where'],
        ],
      },
    },
    {
      heading: 'The records',
      table: {
        head: ['Record', 'When', 'What it does'],
        rows: [
          ['CNAME', 'A subdomain', 'Points the name at the project’s own host — the project, not the name’s first word'],
          ['A', 'The root of a domain', 'Points the name at the server'],
          ['TXT', 'Always', 'Proves the domain is yours'],
          ['MX', 'For mail', 'Routes the mail to the platform'],
          ['SPF', 'For mail', 'Says which servers may send for the domain'],
          ['DKIM', 'For mail', 'The mail’s signature, one selector at a time — the old one stays until the new is live'],
          ['DMARC', 'For mail', 'The policy the receivers read'],
        ],
      },
      note: {
        kind: 'note',
        title: 'A subdomain points at the project, not at itself',
        body: 'The address a subdomain is pointed at is the project’s own host, and it does not matter what the subdomain’s first word is — it is the project’s slug that is the end of the point, not the word. The root of a domain has no CNAME by its own rules, and the A record is the one that does it.',
      },
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/domains                              make one: the name, its kinds, the way
POST /api/v1/projects/:id/domains/:domainId/verify            walk the road, and read where it is
POST /api/v1/projects/:id/domains/:domainId/attach            point it at a deployment — or take it off
GET  /api/v1/projects/:id/domains/:domainId/instructions      the by-hand way: the records, one by one
GET  /api/v1/projects/:id/domains/:domainId/dns-records       the same, with the status on each
POST /api/v1/projects/:id/domains/:domainId/dns-records/auto-configure    the by-platform way: write them
POST /api/v1/projects/:id/domains/:domainId/email-records/auto-configure  the mail's records
GET  /api/v1/projects/:id/domains/:domainId/propagation       one record, or all of them, read by the world's readers
GET  /api/v1/projects/:id/domains/:domainId/wizard            the whole road, with the progress on it`,
        },
      ],
    },
    {
      heading: 'The mail’s signature, turned',
      paragraphs: [
        'The key that signs the mail can be rotated: a new key under a new selector, with the old one kept live until the new one is. That is what keeps mail already in the world — signed under the old key — readable the moment the new one is live.',
        'Rotation is the one act that makes a new key. The self-repair of a broken record rewrites the record but never makes a new key.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/domains/:domainId/dkim/rotate       the new key, the new name, the old kept
GET  /api/v1/projects/:id/domains/:domainId/email-records/status    the mail's records, and the state of each`,
        },
      ],
    },
    {
      heading: 'The certificate',
      paragraphs: [
        'TLS is issued and renewed by the platform, on the way that does not need the record changed: the check comes, and the certificate is there. The status of the certificate is on the domain, and it says what to fix if it cannot be issued — and the renewing is an act you may do, not only one the platform does to itself.',
      ],
      code: [
        {
          label: 'The API',
          code: `GET  /api/v1/projects/:id/domains/:domainId/ssl        the certificate: state, way, the dates, the last error
POST /api/v1/projects/:id/domains/:domainId/ssl/renew      the renewing, started
POST /api/v1/projects/:id/domains/:domainId/ssl/reissue    a new one, forced`,
        },
      ],
    },
    {
      heading: 'The watch over it',
      paragraphs: [
        'A domain that is active is not left. The platform checks it — the records, the routing, the certificate, the mail’s records — and the checking is scored, with the piece that is wrong named. A piece that is wrong opens a matter on the domain, and the mending of it is planned first: what would be done, and what is done of its own motion, and what waits for a hand. The policy of the mending is on the domain, and it is read and set.',
      ],
      code: [
        {
          label: 'The API',
          code: `GET  /api/v1/projects/:id/domains/:domainId/health          the last checking: the score, and the piece that is wrong
GET  /api/v1/projects/:id/domains/:domainId/incidents        the matters, open and closed
GET  /api/v1/projects/:id/domains/:domainId/health-timeline  the score over the time
GET  /api/v1/projects/:id/domains/:domainId/repair-plan      what would be mended — nothing mended
POST /api/v1/projects/:id/domains/:domainId/repair            the mending, by the policy or by the hand
GET  /api/v1/projects/:id/domains/:domainId/repair-policy     and PATCH, the setting of it
GET  /api/v1/projects/:id/domains/:domainId/history            the checking's own record`,
        },
      ],
    },
    {
      heading: 'The zone, whole',
      paragraphs: [
        'A domain that has records the platform did not write is a zone the platform can see but not move — and it sees it without the moving. The reading of the zone as it is, before the platform writes a thing into it, is the guard against the writing over what is live.',
        'What the platform does write is a matter it keeps: one change, made all at once or undone all at once, with the record of what it did, and the taking back of it.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/domains/:domainId/import-zone      the zone as it is, read — do this before auto-configuring
POST /api/v1/projects/:id/domains/:domainId/sync-zone        the platform's records, set to the account's — the not-its-own are not touched
GET  /api/v1/projects/:id/domains/:domainId/export-zone      the zone, out, as its own
POST /api/v1/projects/:id/domains/:domainId/dns-plan        what a sync would do — done to nothing
GET  /api/v1/projects/:id/domains/change-sets/:changeSetId/…   the matters, and their taking back`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The taking away is the one that is safe',
        body: 'Every record the platform overwrote keeps its before, and the taking away of the domain puts the befores back — or takes the record away, when there was no before. A zone that was not the platform’s is the zone it was, when the platform is done with it. The mail’s records are a different matter, and they stay when the website goes.',
      },
    },
    {
      heading: 'From a terminal',
      code: [
        {
          label: 'The CLI — the subset',
          code: `fidscript domains list -p <project>
fidscript domains get <domainId>
fidscript domains create <domain> [--type DEPLOYMENT|EMAIL|API]
fidscript domains get-dns-records <domainId>
fidscript domains check-health <domainId>
fidscript domains delete <domainId> [-y]`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The terminal is not the road',
        body: 'The terminal’s making of a domain is the by-hand way, with no deployment pointed at it: the walking of the road — the checking, the pointing, the certificate, the mending — is on the API, and the SDK has the whole of it. One name per project: a second active name on the same project is not made, and a name already on another project is taken over, not shared — the taking over moves it, and lets the old one go.',
      },
    },
  ],
};
