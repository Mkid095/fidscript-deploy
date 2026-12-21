import type { DocPage } from './types';

export const monitoring: DocPage = {
  slug: 'monitoring',
  title: 'Monitoring',
  description:
    'The numbers a project’s running produces — recorded, watched, and the alerts that fire when a number stays past its line.',
  group: 'Operate',
  blocks: [
    {
      paragraphs: [
        'Monitoring is three things: a store of numbers, rules about when a number has gone wrong, and the places the warning goes. A number is recorded either by you — a call that says what was measured — or by the platform itself, which counts what your live deployments use of the machine, a minute at a time, and keeps that count for a day.',
        'A rule is a line: a metric, a direction, a value, and how long the crossing has to hold. A single blip that comes back inside the line is not a warning. The warning is a crossing that stays — and when it fires, it goes to the channels the rule named, and the delivery is written down, so a rule that warned is not read as silent.',
      ],
    },
    {
      heading: 'Rules and alerts',
      code: [
        {
          label: 'The API',
          code: `POST   /api/v1/projects/:id/monitoring/alerts/rules   { name, metric, condition, threshold, durationSeconds?, severity?, channels? }
GET    /api/v1/projects/:id/monitoring/alerts/rules   and PATCH · DELETE, by the rule's id
GET    /api/v1/projects/:id/monitoring/alerts?status=firing|resolved|pending      the alerts, newest first
POST   /api/v1/projects/:id/monitoring/alerts/:alertId/acknowledge     someone has seen it
POST   /api/v1/projects/:id/monitoring/alerts/:alertId/resolve        it is put right`,
        },
        {
          label: 'The channels the warning goes to',
          code: `POST   /api/v1/projects/:id/monitoring/channels       { name, type, config }
                                             email   { to }          — the mail server's own
                                             slack   { url }         — the incoming webhook
                                             webhook { url, secret? } — the alert, posted as { event, alert }
POST   /api/v1/projects/:id/monitoring/channels/:channelId/test      the channel answers, without a delivery being kept
GET    /api/v1/projects/:id/monitoring/channels        and PATCH · DELETE

# a webhook that has a secret signs its post:
# the body is { event: "alert.firing", alert }, and the head carries
# x-fidscript-signature: sha256=<digest of the body, under the secret>`,
        },
      ],
      note: {
        kind: 'note',
        title: 'How long a crossing has to hold',
        body: 'The rule’s duration is the holding: a crossing that comes back inside the line is not an alert, and an alert that keeps crossing needs one more number to become firing — the move from held to fired is made by the next sample of the metric, not by the clock. A metric that stops being recorded never escalates, and the platform only samples the deployments that are live.',
      },
    },
    {
      heading: 'The numbers',
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/monitoring/metrics      { metric, value, labels? }   — recording one, and the rules look at it
GET  /api/v1/projects/:id/monitoring/metrics       ?metric=&startTime=&endTime=   up to 1,000, newest first
GET  /api/v1/projects/:id/monitoring/metrics/:metric/summary    ?interval=5m|15m|1h|6h|24h|7d
                                                  the line over the interval, with least, most, mean and the now
GET  /api/v1/projects/:id/monitoring/stats          alerts firing · numbers recorded · channels set`,
        },
      ],
    },
    {
      heading: 'The counting of the running',
      paragraphs: [
        'The deployments that are up are counted by the platform itself, once a minute: the memory and the time their containers take. The count is kept for the day — the charts of a project read the day, not an archive, and anything older lives in the platform’s own observability, which the dashboards below read.',
      ],
    },
    {
      heading: 'The scrape door',
      paragraphs: [
        'The platform keeps a door in the shape outside counters read: at the platform’s root, not under the API. Two numbers are always there — that the platform is up, and how many alerts are firing. A project’s numbers come through only with the key the operator has set, and a key that has not been set means the project’s numbers are not served at all: the answer is their absence, not a refusal.',
      ],
      code: [
        {
          label: 'The door',
          code: `GET /metrics        the platform's root — not under the api/v1 prefix
# always:    fidscript_up 1      fidscript_alerts_firing <n>
# with the key:    fidscript_metric_value{project="…",metric="…"} <v>
# the key is the operator's: one value, or the file it is kept in`,
        },
      ],
    },
    {
      heading: 'From a terminal',
      code: [
        {
          label: 'The CLI',
          code: `fidscript monitoring metrics <metric> -p <project>
fidscript monitoring alerts list [--status firing]
fidscript monitoring alerts acknowledge <alertId>
fidscript monitoring alerts resolve <alertId>
fidscript monitoring rules list
fidscript monitoring channels list | test <channelId>`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The terminal does not write the rules',
        body: 'It reads, and it acknowledges and resolves. Making a rule or a channel, and changing them, is the API and the SDK: the terminal’s rule commands are the listing one.',
      },
    },
    {
      heading: 'Grafana',
      paragraphs: [
        'The platform’s own dashboards have the whole picture, and they are where the power users go. The Monitoring screen links straight to them.',
      ],
      note: {
        kind: 'note',
        title: 'Every number is read, not remembered',
        body: 'A number the platform cannot know reads “Not available”. It never reads zero it did not read.',
      },
    },
  ],
};
