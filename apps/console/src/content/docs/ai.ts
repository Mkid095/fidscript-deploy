import type { DocPage } from './types';

export const ai: DocPage = {
  slug: 'ai',
  title: 'The AI assistant',
  description:
    'The assistant a project talks to — for a chat, and for grounded answers about its own errors, its setup, and a deploy.',
  group: 'Operate',
  blocks: [
    {
      paragraphs: [
        'Every project has an assistant. It does two kinds of work: it holds a conversation, and it answers with the project’s own state in front of it — the deployment’s status, the alerts that are firing, the recent error and fatal logs, the public templates. An answer is grounded in the machine, not a guess.',
        'The platform carries the model key; the project only needs its own credential.',
      ],
    },
    {
      heading: 'A conversation',
      paragraphs: [
        'A conversation is the running thread: messages in, the assistant’s replies in, both kept. One call answers without the thread.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST   /api/v1/projects/:id/ai/conversations            start a thread
GET    /api/v1/projects/:id/ai/conversations              the threads (newest first)
POST   /api/v1/projects/:id/ai/conversations/:id/messages say something, get the reply
DELETE /api/v1/projects/:id/ai/conversations/:id          drop a thread

POST   /api/v1/projects/:id/ai/chat                       one-shot: reuses the latest thread, or starts one`,
        },
        {
          label: 'Say something',
          code: `POST /api/v1/projects/<id>/ai/conversations/<cid>/messages
{ "content": "why did the last deploy fail?" }

# the reply — the user line and the answer are both kept in the thread
{ "content": "…", "model": "gemini-1.5-flash", "tokenCount": 380, "latencyMs": 1240 }`,
        },
      ],
    },
    {
      heading: 'The grounded answers',
      paragraphs: [
        'Four actions read the project’s own state before answering, so they are about this project, not in general.',
      ],
      code: [
        {
          label: 'The four actions',
          code: `POST /api/v1/projects/:id/ai/diagnose          { "error": "…", "context": "…", "deploymentId": "…" }
                                                 → { diagnosis, fix, prevention, links }

POST /api/v1/projects/:id/ai/recommendations   { "resourceType": "database", "currentSetup": "…" }
                                                 → { recommendations, estimatedCost, scalingStrategy }

POST /api/v1/projects/:id/ai/deploy            { "deploymentId": "…", "action": "why-stuck" }
                                                 → { status, issues, suggestions }

POST /api/v1/projects/:id/ai/generate          { "description": "a POS that syncs across tills" }
                                                 → { structure, template, features, setupSteps }`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The answer may be raw',
        body: 'The actions ask the model for a shape and read it. When it answers in its own words instead, the reply comes back as { raw: "…" } — the words, unshaped. A client handles both.',
      },
    },
    {
      heading: 'The credential',
      paragraphs: [
        'A conversation or an action is called with any credential that belongs to the project: a project key, an account key acting as its owner, the project’s email key, or a signed-in member. The model key is the platform’s, and the operator sets it — a platform without it still runs, but every assistant answer is the one that says so.',
      ],
      note: {
        kind: 'note',
        title: 'REST only, for now',
        body: 'There is no CLI command or SDK module for the assistant yet; the routes above are the whole surface. Secrets the project logs carry are redacted before they reach the model — an api key, a database url, a bearer token, a password.',
      },
    },
  ],
};
