import type { DocPage } from './types';

export const scheduler: DocPage = {
  slug: 'scheduler',
  title: 'Scheduler',
  description:
    'Work that runs on a calendar: a schedule, a target, a record of every run it has made.',
  group: 'Platform',
  blocks: [
    {
      paragraphs: [
        'A schedule is a rule written down: when something runs, and what it runs. The when is a five-field cron, read in the clock you choose for the job — the platform’s default is UTC, and the clock is the job’s own, not the machine’s. The what is a function, or an address: a job that runs a function runs it exactly the way a call would, and a job that runs an address posts to it.',
        'The rule does not fire the work itself. Every tick is put on the platform’s own bus, and a worker takes it up — with a lease, a heartbeat, and a retry with a backoff — so the record of a run is separate from the run, and a worker that dies leaves the run to be picked up, not lost.',
      ],
    },
    {
      heading: 'What a job holds',
      table: {
        head: ['Setting', 'What it is', 'The default'],
        rows: [
          ['name', 'What the job is called', '—'],
          ['cronExpression', 'When it runs — five fields', '—'],
          ['timezone', 'Which clock the rule is read in', 'UTC'],
          ['functionId', 'The function it runs, when that is the target', ''],
          ['endpoint', 'The address it posts to, when that is the target', ''],
          ['payload', 'What the target is given', ''],
          ['retryAttempts', 'How many tries a failed run gets', '3'],
          ['retryDelaySeconds', 'The first wait between tries; it doubles each time', '60'],
          ['timeoutSeconds', 'How long a run may take', '300'],
          ['enabled', 'Whether the rule is ticking', 'on'],
        ],
      },
    },
    {
      heading: 'The API',
      code: [
        {
          label: 'The endpoints',
          code: `POST   /api/v1/projects/:id/cron                            a job
GET    /api/v1/projects/:id/cron
GET    /api/v1/projects/:id/cron/:jobId                     with the kind of target it is, read off it
PATCH  /api/v1/projects/:id/cron/:jobId                      the expression is checked again, and the rule re-ticked
DELETE /api/v1/projects/:id/cron/:jobId

POST   /api/v1/projects/:id/cron/:jobId/trigger              run it now, the payload overridden if you say so
GET    /api/v1/projects/:id/cron/:jobId/next-run
GET    /api/v1/projects/:id/cron/:jobId/simulate             the next few fire times, dry
POST   /api/v1/projects/:id/cron/simulate-expression          the same, for any expression: { cronExpression, timezone?, count? }
GET    /api/v1/projects/:id/cron/:jobId/runs                 every run, newest page first: ?status=&limit=&cursor=
GET    /api/v1/projects/:id/cron/:jobId/stats                 the last fifty runs: the rate, the average, the sparkline
POST   /api/v1/projects/:id/cron/:jobId/runs/:runId/replay    run a past run again, with the payload it had`,
        },
      ],
    },
    {
      heading: 'Every run is a record',
      paragraphs: [
        'A run carries its state — running, done, failed, skipped — and how it got there: on the tick, by retry, by hand, or recovered from a worker that died mid-run. It carries the payload it ran with, the attempt it was, how long it took, and what it failed on — a timeout, a bad payload, the target being down, or the machine itself.',
        'Two ticks that land on the same instant are one run: the record deduplicates, and the second one gets an answer that says so.',
      ],
      note: {
        kind: 'note',
        title: 'A replay needs the record to have run',
        body: 'A replay re-runs a past run’s own payload. A run the worker never picked up — a crash before it started — has no payload to replay, and the answer says the replay is not available, not that it is.',
      },
    },
    {
      heading: 'From a terminal',
      code: [
        {
          label: 'The CLI',
          code: `fidscript cron list -p <project>
fidscript cron get <jobId>
fidscript cron create <name> <schedule> [--url <endpoint>]     a job that posts to an address
fidscript cron update <jobId> [--schedule …] [--enabled true|false]
fidscript cron trigger <jobId>
fidscript cron delete <jobId>`,
        },
        {
          label: 'The SDK — the kinds the terminal does not make',
          code: `// a job that runs a function, or sends an email, or publishes to a queue
const job = await sdk.cron.create(projectId, {
  name: 'nightly', cronExpression: '0 2 * * *', timezone: 'Europe/Lisbon',
  functionId: '…',            // a function job
});
await sdk.cron.simulate(projectId, job.id, 5);                // the next five fire times
await sdk.cron.replay(projectId, job.id, runId);              // a past run, again`,
        },
      ],
    },
    {
      heading: 'What a job may target',
      note: {
        kind: 'warning',
        title: 'Two targets are the ones that run',
        body: 'A function and an address are what the worker executes, and the two are what to build on. The email and queue settings exist in the API and the SDK — a job can be made with them — but the worker’s path does not yet dispatch them, and a job of that kind enqueued by the tick fails for want of the address. Use http and function; the rest is a door marked not yet.',
      },
    },
    {
      heading: 'When a schedule is not ticking',
      paragraphs: [
        'The rules are re-read from the record when the platform starts, and the ones that are on are the ones that tick. A platform that came back up with its record out of reach starts without its schedules, and says nothing — so the platform keeps a heartbeat, and the health of the scheduler is read from it: a heartbeat older than three minutes is a scheduler that is not ticking.',
      ],
    },
  ],
};
