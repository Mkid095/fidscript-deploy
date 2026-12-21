import type { DocPage } from './types';

export const realtime: DocPage = {
  slug: 'realtime',
  title: 'Realtime',
  description:
    'The live layer a project speaks over — channels, presence, and the platform’s own events, pushed not polled.',
  group: 'Build',
  blocks: [
    {
      paragraphs: [
        'A project has a live layer. It is two things together: a set of named channels that carry messages and presence between the devices that open them, and a fan-out of the platform’s own events — a deployment that lands, a function that runs, a queue that drains — pushed to the project that owns them.',
        'The channels are the application’s; the platform events are the platform telling the application what it did. Both ride one socket, and both are read by the project that opened them.',
      ],
    },
    {
      heading: 'The socket',
      paragraphs: [
        'A device opens one connection, signs in with the project’s credential or its own session, and takes part. It joins a channel, sends into it, sets its presence, and — separately — subscribes to the project, and from then on the platform’s events arrive on their own names.',
      ],
      code: [
        {
          label: 'The events, one way and the other',
          code: `# device → server
join_channel      { channelId, token? }   →  a presence snapshot; the others are told
message           { channelId, content, event? }   →  broadcast to the channel
set_presence      { channelId?, status }            →  presence_update to the channel
subscribe_project { projectId }                       →  the platform's events, by name
leave_channel / unsubscribe_project                    →  the others are told

# server → device
connected, client_joined, client_left, presence, presence_update, channel_deleted,
and the platform's own events: deployment.status_changed, function.invoked, …`,
        },
        {
          label: 'The SDK',
          code: `const rt = sdk.realtime;
await rt.connect(apiKey, projectId);                 // one socket, the credential in hand
const off  = await rt.subscribeDeployments(projectId, (e) => { /* the platform shipped */ });
const send = await rt.createChannel(projectId, 'tills', false);
// on the socket: join send.id, message into it, set_presence — the other tills follow`,
        },
      ],
    },
    {
      heading: 'The channels, by the API',
      code: [
        {
          label: 'The endpoints',
          code: `POST   /api/v1/projects/:id/realtime/channels                 a channel, named, private or not
GET    /api/v1/projects/:id/realtime/channels
GET    /api/v1/projects/:id/realtime/channels/:id
DELETE /api/v1/projects/:id/realtime/channels/:id
GET    /api/v1/projects/:id/realtime/channels/:id/messages    the history, paged
POST   /api/v1/projects/:id/realtime/channels/:id/token       a token for a private channel, shown once
POST   /api/v1/projects/:id/realtime/presence                  this device's status, for a channel
GET    /api/v1/projects/:id/realtime/channels/:id/presence`,
        },
      ],
    },
    {
      heading: 'Presence',
      paragraphs: [
        'A device says what it is — online, away, busy, or off — for a channel, and the channel is told. The ones that are there is the answer to “who is at a till right now”.',
      ],
    },
    {
      note: {
        kind: 'note',
        title: 'Two things called “realtime” that are not this',
        body: 'The per-table change stream on a managed Postgres, and Instant’s own live queries, are each a different thing with the same word. This is the project’s socket layer: channels, presence, and the platform’s own events. And the message history is read by the page, though nothing writes it yet — a channel’s memory is the connection, not a store.',
      },
    },
  ],
};
