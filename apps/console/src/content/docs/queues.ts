import type { DocPage } from './types';

export const queues: DocPage = {
  slug: 'queues',
  title: 'Queues',
  description:
    'Messages that outlive a request: a project’s own named queues, delivered to a function, an address, or nowhere.',
  group: 'Platform',
  blocks: [
    {
      paragraphs: [
        'A queue is a named stream of messages a project publishes, and something takes them up when it is ready. The messages are held on the platform’s own bus — one shared stream, a subject per queue — and each one leaves an audit row the project can read back, so the record of what happened is separate from the act of it happening.',
        'Delivery is not something the application does. A worker on the platform pulls each queue, takes its messages, and sends them to where they are pointed.',
      ],
    },
    {
      heading: 'Where a message goes',
      paragraphs: [
        'A message is pointed at a target in the headers it is published with. There are three, and the third is the default — which is to say, publishing to a queue without a target is a record of work, not the work itself.',
      ],
      code: [
        {
          label: 'The target headers, at publish time',
          code: `# to a function
headers: { "x-target-type": "function", "x-target-function-id": "…" }

# to an address — a POST, its headers followed, thirty seconds to answer
headers: { "x-target-type": "http", "x-target-url": "https://…" }

# to nowhere — the worker takes the message and logs it; this is the default
headers: { "x-target-type": "internal" }`,
        },
      ],
    },
    {
      heading: 'The life of a message',
      list: [
        'It is published, whole, optionally some seconds later than now.',
        'The worker takes it and sends it to its target — or, if it is not yet due, holds it and waits out the delay.',
        'The target that answers is acknowledged; the target that fails is given back, with a backoff, up to the queue’s attempts.',
        'What outlives its attempts goes to the queue’s dead letter, recorded with its reason.',
      ],
      note: {
        kind: 'note',
        title: 'Nothing is lost, and nothing is run twice',
        body: 'A worker that dies mid-message leaves the message to be redelivered; a target that takes it again after failing is the queue’s retries, not a duplication. The dead letter is where the ones that outlive their attempts live, and it is a queue of its own.',
      },
    },
    {
      heading: 'The API',
      code: [
        {
          label: 'The endpoints',
          code: `POST   /api/v1/projects/:id/queues                          a queue: { name, type?, retryAttempts?, … }
GET    /api/v1/projects/:id/queues
PATCH  /api/v1/projects/:id/queues/:queueId                  retention, the limits, the retries
DELETE /api/v1/projects/:id/queues/:queueId

POST   /api/v1/projects/:id/queues/:queueId/messages         { body, headers?, delaySeconds? } → { messageId, scheduledAt }
POST   /api/v1/projects/:id/queues/:queueId/messages/batch

GET    /api/v1/projects/:id/queues/:queueId/messages         the audit trail, paged: ?status=pending|delivered|acknowledged|failed|dead_lettered
POST   /api/v1/projects/:id/queues/:queueId/consume          pull the pending ones, to look over
POST   /api/v1/projects/:id/queues/:queueId/ack               { messageIds }
POST   /api/v1/projects/:id/queues/:queueId/retry             back to pending, the attempts up by one
POST   /api/v1/projects/:id/queues/:queueId/dead-letter       into the dead letter, with a reason
POST   /api/v1/projects/:id/queues/:queueId/purge             { includeDlq? }

GET    /api/v1/projects/:id/queues/:queueId/stats             the depth, and the count per status`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The by-hand ones are for looking',
        body: 'Consume and ack move the audit row, not the bus: the real taking-up is the worker’s, and the endpoints are how you inspect what is pending and say what happened to it. The depth in the stats is the bus’s own count, which is the true one.',
      },
    },
    {
      heading: 'From a terminal',
      code: [
        {
          label: 'The CLI',
          code: `fidscript queues list -p <project>
fidscript queues get <queueId>
fidscript queues create <name> [--type stream|queue|workqueue]
fidscript queues publish <queueId> <message>
fidscript queues purge <queueId> [--include-dlq]
fidscript queues delete <queueId>`,
        },
      ],
      note: {
        kind: 'warning',
        title: 'Two flags the terminal does not send',
        body: 'create’s --retention and publish’s --delay are accepted and then not sent: the queue gets its default seven-day retention, and the message publishes straight away. The delay and the target headers go in through the API and the SDK, which is where a message is properly aimed.',
      },
    },
    {
      heading: 'When the bus is down',
      paragraphs: [
        'A publish while the bus is out of reach still lands: the message is recorded, an event says the publish ran degraded, and it waits for the bus to come back before anything delivers it. A queue is a promise that outlives a machine; the degraded mode is what keeps it so.',
      ],
    },
  ],
};
