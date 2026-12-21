import type { DocPage } from './types';

export const limits: DocPage = {
  slug: 'limits',
  title: 'Limits',
  description: 'The numbers a workload is built against, in one place.',
  group: 'Operate',
  blocks: [
    {
      paragraphs: [
        'The caps below are the ones a workload is actually built against — the defaults and the maximums, so a design can be checked before it is deployed rather than discovered at the limit.',
        'Each can be raised where the platform exposes a knob; the rest are the platform’s own ceilings.',
      ],
    },
    {
      heading: 'Functions',
      table: {
        head: ['Limit', 'Default', 'Maximum'],
        rows: [
          ['Memory per call', '256 MB', '1,024 MB'],
          ['Timeout', '30 s', '300 s'],
          ['Code (a file, or a --dir bundle, minified)', '—', '10 MB'],
          ['Request body (JSON, text, or raw bytes)', '—', '10 MB'],
          ['Response', '—', '10 MB'],
        ],
      },
      note: {
        kind: 'note',
        title: 'The runtimes',
        body: 'Node 20 and Python 3.11. A call runs in a fresh, network-isolated sandbox — one call at a time per function, no standing worker.',
      },
    },
    {
      heading: 'Email',
      table: {
        head: ['Limit', 'Value'],
        rows: [
          ['Attachments per message', '10 files'],
          ['One attachment', '10 MB'],
          ['Attachments total, one message', '15 MB'],
        ],
      },
    },
    {
      heading: 'The database',
      paragraphs: [
        'A managed Postgres is reached through the pooler, which is what keeps a burst of connections from taking the database down. The pooler’s port, not Postgres’s, is the one an application uses.',
      ],
    },
    {
      heading: 'The data plane',
      paragraphs: [
        'A read of one collection is paged: a query takes a limit, and a cursor to go further. A shop’s whole history is loaded across pages, not cut to a fixed chunk — a read that would otherwise come back truncated comes back complete when it is paged.',
      ],
      note: {
        kind: 'note',
        title: 'Where the numbers live',
        body: 'The function limits are set on the function itself (memory, timeout); the others are the platform’s. When one of them is the wall a design hits, the limit here is the thing to change, not a guess.',
      },
    },
  ],
};
