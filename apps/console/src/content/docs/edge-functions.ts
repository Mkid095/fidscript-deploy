import type { DocPage } from './types';

export const edgeFunctions: DocPage = {
  slug: 'edge-functions',
  title: 'Edge functions',
  description:
    'The code the platform runs for you — a webhook, a job, a handler.',
  group: 'Build',
  blocks: [
    {
      paragraphs: [
        'A function is a piece of code the platform runs. It is not a top-level thing in the menu — it belongs to a project, and it appears in the sidebar only when the project has one.',
      ],
    },
    {
      heading: 'What a function is made of',
      table: {
        head: ['Setting', 'What it is'],
        rows: [
          ['name', 'What it is called, and how it is addressed'],
          ['runtime', 'What runs it'],
          ['entryPoint', 'The file and the export the platform calls'],
          ['memoryMb', 'How much memory it may use'],
          ['timeoutSeconds', 'How long it may run'],
          ['envVars', 'The variables it sees'],
        ],
      },
    },
    {
      heading: 'The runtimes',
      list: [
        'Node — Node 20, image node:20-alpine.',
        'Python — Python 3.11, image python:3.11-alpine.',
      ],
      note: {
        kind: 'note',
        title: 'Deno is not a runtime here',
        body: 'A Deno edge function ports to Node. The web APIs (fetch, Response, FormData, web crypto) and Buffer are all available; what changes is the import specifiers — a --dir bundle inlines them into one CommonJS file, since the sandbox has no node_modules and, by default, no network either.',
      },
    },
    {
      heading: 'The handler — the contract',
      paragraphs: [
        'The file exports a handler, called with one event argument. What the event is depends on the door the call came in through.',
      ],
      code: [
        {
          label: 'A minimal Node handler',
          code: `module.exports = {
  async handler(event) {
    // via the public URL, event is:
    //   { body, authorization, headers, 'content-type' }
    //   (+ event.bodyBase64 when the body is binary / multipart)
    // via \`functions invoke\`, event is the payload you passed.

    // return a value -> 200 with the JSON body
    return { ok: true };

    // or set the answer yourself — a web Response, or { statusCode, headers, body }:
    // return new Response('created', { status: 201, headers: { 'Content-Type': 'text/plain' } });
    // return { statusCode: 404, headers: { 'Content-Type': 'application/json' }, body: { error: 'not found' } };
  },
};`,
        },
      ],
      note: {
        kind: 'note',
        title: 'Errors are statuses, not just failures',
        body: 'A thrown error comes back as a 500 with the message; a call that outlives its timeout is a 504, not a hang. A returned value is a 200; a returned Response or { statusCode, headers, body } carries that status and those headers back to the caller.',
      },
    },
    {
      heading: 'The email side-effect (in-process send)',
      paragraphs: [
        'A handler that must send a transactional email does not call an API from the sandbox — it asks the platform, in the same answer. Return the mail alongside your result:',
      ],
      code: [
        {
          label: 'Ask the platform to send, get the message id back',
          code: `module.exports = {
  async handler(event) {
    return {
      ok: true,
      // consumed by the runner, never echoed back:
      email: {
        to: event.body.customerEmail,      // string or string[]
        subject: 'Your receipt',
        html: '<p>…</p>',
        // from: 'receipts@mydomain.com',   // …or a raw address, or
        fromAliasId: '…',                  // …your FIDScript Email alias id
      },
    };
  },
};`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The outcome comes back three ways',
        body: 'The runner sends through the project’s own SMTP path (no sandbox network, no self-call) and reports it: emailResult in your JSON body ({ status: "queued" | "failed" | "rejected", messages[] with messageId/providerMessageId — the same id the email webhooks later report on bounced/delivered, so audits can match on it }), plus x-fidscript-email-message-id / x-fidscript-email-status response headers, and the run log. A failed send never fails the call — it rides back as emailResult.status "failed" with the reason. text or html (at least one) is required; attachments are not in this bridge yet.',
      },
    },
    {
      heading: 'The limits',
      table: {
        head: ['Setting', 'The default', 'The maximum'],
        rows: [
          ['memoryMb', '256 MB per call', '1,024 MB'],
          ['timeoutSeconds', '30 s', '300 s'],
          ['code', 'a single file, or a --dir bundle (minified)', '10 MB'],
          ['request body', 'JSON, text, or raw bytes', '10 MB'],
          ['response', 'a value, a Response, or { statusCode, headers, body }', '10 MB'],
          ['network', 'none — the sandbox is fully isolated', 'operator opt-in egress (the host’s FUNCTIONS_SANDBOX_NETWORK)'],
        ],
      },
      note: {
        kind: 'note',
        title: 'A call runs in a fresh sandbox',
        body: 'Each call starts a new, isolated process: caps dropped, no-new-privileges, read-only root, a memory/pid cap, and — by default — no network at all. That is why a --dir is bundled before deploy, and why a dashboard that fires several calls in a row pays the startup on each. Concurrency is one call at a time per function; there is no standing worker. A host operator can opt a box into outbound egress (FUNCTIONS_SANDBOX_NETWORK, e.g. the compose fidscript-functions bridge) so a function may call its own backends — the isolation caps above are all still in force; only the network attaches.',
      },
    },
    {
      heading: 'Calling one',
      paragraphs: [
        'A function is invoked, and it answers. The invocation is recorded, and the log of it is kept.',
      ],
      code: [
        {
          label: 'The API',
          code: `GET    /api/v1/projects/:id/functions
POST   /api/v1/projects/:id/functions
POST   /api/v1/projects/:id/functions/:functionId/deploy
POST   /api/v1/projects/:id/functions/:functionId/invoke`,
        },
      ],
    },
    {
      heading: 'A URL of its own',
      paragraphs: [
        'A function that an outside system must reach — a webhook receiver, a payment callback, a public endpoint of the application — is switched to a public URL, not left calling through the project’s API key.',
        'Turning it on gives the function a token and a URL: POST /api/v1/public/functions/<token>. The request’s own Authorization header, when there is one, is passed through to the code, which verifies it. The origins it may be called from are set on the switch itself — a comma list, or all of them. Turning it off clears the token, so nothing that is switched off stays callable.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/functions/:functionId/public-access
{
  "isPublic": true,
  "publicCors": "https://app.example.com,https://m.example.com"
}

POST /api/v1/public/functions/<publicToken>
{ "event": { } }`,
        },
        {
          label: 'The CLI',
          code: `npx --registry=https://registry.fidscript.com @fidscript-deploy/cli functions public <name> --cors https://app.example.com
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli functions public <name> --off`,
        },
      ],
      note: {
        kind: 'note',
        title: 'What the token is, and what it is not',
        body: 'The public URL is the function’s own address, and the token in it is not a credential for the platform — it routes to this function only. The application’s own authentication happens inside the code, on the Authorization header that is passed through, or on whatever the caller sends.',
      },
    },
    {
      heading: 'The logs',
      paragraphs: [
        'Every invocation is logged: how long it took, whether it worked, and what it said.',
        'The project’s Logs screen is where they are read.',
      ],
    },
  ],
};
