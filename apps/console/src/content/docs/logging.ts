import type { DocPage } from './types';

export const logging: DocPage = {
  slug: 'logging',
  title: 'Logging',
  description:
    'A project’s own named log streams — written by you or by the deployed application, read back, tailed live, and shipped out.',
  group: 'Operate',
  blocks: [
    {
      paragraphs: [
        'Logging is streams: named streams on a project, each with its own kind and its own retention, and the entries in them written either by you or by the application deployed on the project. These are the project’s own streams — a separate store from the platform’s, and the two are not mixed.',
      ],
    },
    {
      heading: 'The streams',
      code: [
        {
          label: 'The API',
          code: `POST   /api/v1/projects/:id/logs/streams      { name, type, retentionDays? }
                                              kind: application · function · deployment · email · system · audit
                                              retention: thirty days, unless the stream names its own
GET    /api/v1/projects/:id/logs/streams
GET    /api/v1/projects/:id/logs/streams/:streamId      and DELETE — the entries go with the stream
POST   /api/v1/projects/:id/logs                       { stream, level, message, metadata? }    one entry
POST   /api/v1/projects/:id/logs/batch                  { logs: [ … ] }                          a lot of them
GET    /api/v1/projects/:id/logs                          ?stream=&level=&startTime=&endTime=&search=&limit=&cursor=
GET    /api/v1/projects/:id/logs/streams/:streamName      the same, scoped to one
GET    /api/v1/projects/:id/logs/streams/:streamName/timeline   ?interval=5m|15m|1h|6h|24h — the count per level over the window
GET    /api/v1/projects/:id/logs/stats                    the totals, by level
GET    /api/v1/projects/:id/logs/stream                     the live tail: ?stream=&level=, events as they land`,
        },
      ],
      note: {
        kind: 'note',
        title: 'An unknown stream is created, not refused',
        body: 'An entry written to a stream that does not exist yet does not fail: the stream is created, of kind application, and the entry goes in. Naming the stream is the act that keeps this from happening — it is also where the kind and the retention are set.',
      },
    },
    {
      heading: 'The application’s own writing',
      paragraphs: [
        'A deployed application has its own door for its logs, and that door does not take a sign-in — it takes the project’s key in the header, on a call that needs nothing else. That is the door the code that is already out in the world reaches, and it is bulk: a lot of entries in one call, each carrying its own stream name.',
      ],
      code: [
        {
          label: 'The door',
          code: `POST /api/v1/logs/ingest       public — no sign-in; the project's key in the header
# header:    X-API-Key: fpk_…
# body — a lot of entries, each naming its own stream in "source":
{ "logs": [ { "level": "info", "source": "checkout", "message": "…", "correlationId": "…", "timestamp": "…" } ] }
# the answer — 202, and what it took:    { accepted, overQuota, results: [ … ] }`,
        },
      ],
      note: {
        kind: 'note',
        title: 'A stream has a soft line on its volume',
        body: 'Fifty thousand entries a day, per stream. The one that goes past it is not turned away — it goes in, the answer marks it as over the line, and the going-over is counted and fed to the alerts. The line is the saying of “there is a lot”, not the stopping of it.',
      },
    },
    {
      heading: 'Reading back, and the live tail',
      paragraphs: [
        'Entries are read back by stream, by level, over a time window, with a search in them. The tail is the open read: the stream held open, and the entries that come in arriving as they come — the watching, one per reader, with a second or so between the entry and its arriving.',
      ],
      code: [
        {
          label: 'The CLI — the tail, from a terminal',
          code: `fidscript logs tail -p <project> [-s <stream>] [-l <level>]
# a stream not named is the default one; a level not named is info and up;
# the going-on is the terminal's own: it stops with the hand on the keys`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The tail is a poll, not a push',
        body: 'The live tail re-reads the store every second, so an entry can lag its arrival by up to that second. It is the watch, not the wire: a reader that closes stops reading, and nothing is held for it.',
      },
    },
    {
      heading: 'Where entries go out',
      paragraphs: [
        'An entry that is written can also be shipped, where the project has set a where: an address that takes the call, or the platform’s own store. Shipping is by the lot — a thousand entries or half a minute, whichever comes first — and a ship that does not get through is kept, tried again, and the not-getting-through is written down, not passed over.',
      ],
      note: {
        kind: 'note',
        title: 'The keeping runs itself',
        body: 'Entries past their stream’s retention are swept on the platform’s own clock, six hours at a time, in lots that do not hold the store. The retention is the one named when the stream was made; one not named is the thirty days.',
      },
    },
  ],
};
