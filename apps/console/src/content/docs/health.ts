import type { DocPage } from './types';

export const health: DocPage = {
  slug: 'health',
  title: 'Project health',
  description:
    'The one answer to “what is actually happening with this project’s services”, read from the source of each.',
  group: 'Operate',
  blocks: [
    {
      paragraphs: [
        'A project can have more than one service running on it — a deployment, a database, the data plane, mail, schedules, functions, storage. The health report answers the one question about all of them at once: what is each of them doing right now?',
        'The platform goes to each service’s own source of truth and reads it — not its memory of it — and the report is what it read. It is read-only in the whole of it: a report never restarts anything or changes anything.',
      ],
    },
    {
      heading: 'The report',
      code: [
        {
          label: 'The API',
          code: `GET /api/v1/projects/:id/health                     the report — kept warm for a minute
GET /api/v1/projects/:id/health?refresh=true        read it again, fresh

# the answer — one word for the whole, and one line for each service
{
  "overall": "degraded",
  "services": [
    { "service": "deployment", "configured": true,  "state": "healthy" },
    { "service": "database",   "configured": true,  "state": "unhealthy", "reason": "…" },
    { "service": "email",      "configured": false, "state": "not_configured" }
  ]
}`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The words the report uses',
        body: 'A service that is set for the project reads healthy, degraded, or unhealthy. One that is not set reads not configured and is left out of the whole. The overall is the worst of the services that are set — and a check that could not finish reads unknown, and unknown rolls up to degraded, because a service that cannot be read is not one that is fine.',
      },
    },
    {
      heading: 'Where it is read',
      paragraphs: [
        'The report is on the API and on the console’s screen. The terminal and the SDK do not have it — not by accident: it is a platform-side read, and the report is kept for a minute and shared, so a second reader is not made to look again.',
      ],
    },
  ],
};
