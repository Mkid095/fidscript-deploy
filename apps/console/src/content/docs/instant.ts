import type { DocPage } from './types';

export const instant: DocPage = {
  slug: 'instant',
  title: 'Instant',
  description:
    'The data plane a project’s app talks to — its tables, app users, permissions and files.',
  group: 'Build',
  blocks: [
    {
      paragraphs: [
        'A project’s backend is an Instant app: its tables, its users, its permission rules and its files. The application reaches it through Instant’s own SDK; this page is the operator’s side of that seam — provisioning it, reading its address, and moving data in.',
      ],
    },
    {
      heading: 'The connection',
      paragraphs: [
        'A project holds one Instant app. It is provisioned once, and from then on it is what the application’s data lives in. A deployed application does not need a token to reach it: the deployment carries the address, and the application signs in with its own user, against which Instant runs its permission rules.',
      ],
      code: [
        {
          label: 'What a deployment carries',
          code: `INSTANT_APP_ID      the app's id
INSTANT_API_URI     where the app's API is
INSTANT_WS_URI      where its realtime session is
INSTANT_STORAGE_URI where its files live
INSTANT_DASH_URI    the console the operator manages it in`,
        },
        {
          label: 'The API and the CLI',
          code: `GET   /api/v1/projects/:id/instant              the app, and whether the data plane is up
GET   /api/v1/projects/:id/instant/health        the data plane's own state, read live
GET   /api/v1/projects/:id/instant/config        what a deployment needs to reach it

fidscript instant status      the app, and the data plane's up/down
fidscript instant config      the address, for an operator to point a tool at`,
        },
      ],
    },
    {
      heading: 'The credential',
      paragraphs: [
        'One credential runs the data plane as its full administrator: it creates schema, writes the permission rules, and moves rows. It is the platform’s own credential for the app — the same one the Instant CLI and the bulk import run on — and it is never shown by default.',
        'It is read back for the owner and the admin, shown once, in that response only. It is not written anywhere else; it is the kind of thing a screenshot should not carry.',
      ],
      code: [
        {
          label: 'Read it back',
          code: `GET /api/v1/projects/:id/instant/admin-token     owner / admin only

npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant credentials -p <project>`,
        },
      ],
      note: {
        kind: 'warning',
        title: 'Who may read it',
        body: 'A developer who can only read the project gets a 403 — that is the answer to “who is allowed to see my app’s back door?”.',
      },
    },
    {
      heading: 'Moving data in — the shape, then the rows',
      paragraphs: [
        'A migration is two halves. The first is the shape of the data plane without its data: the schema, the attribute table and the permission rules. Recreate the far side from that, and the rows follow, one batch at a time, checked against a count.',
        'A row that carries an id is an upsert, so replaying the same file changes nothing it already wrote — that is how a stopped import resumes. A row without an id is a create; give migrated rows their own stable ids and the whole file is safe to replay end to end.',
      ],
      code: [
        {
          label: 'The CLI',
          code: `# the shape, without the data: schema, attributes, permission rules
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant export-schema -p <project> -o far-side.json

# the rows in: one JSONL file, resumable batches
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant import rows.jsonl -p <project> --batch 200

# the number an import is checked against (a paged read: a full page is a floor)
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant count user -p <project>`,
        },
      ],
    },
    {
      heading: 'Rotating the credential',
      paragraphs: [
        'Rotating the token replaces it: at the data plane the old value stops the moment the call returns. But on this platform’s own routes — the CLI, the bulk import, the count — the old value keeps answering for a configurable grace window, so a rotation does not break every credential at once. Set the window with --grace; the answer says when it closes.',
      ],
      code: [
        {
          label: 'The CLI — rotate, with the window',
          code: `npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant rotate-token -p <project>
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant rotate-token -p <project> --grace 720`,
        },
      ],
      note: {
        kind: 'note',
        title: 'Close the window',
        body: 'Update every credential that still holds the old value — a deployed app’s environment, an Instant CLI login — before the grace window closes. After it does, the old value answers nowhere.',
      },
    },
    {
      heading: 'Is the data plane up?',
      paragraphs: [
        'The data plane is a service on the machine, and it can drop. A sign-in route that starts returning 500s can be checked against its own health read to say “the data plane dropped at ten-oh-five” instead of guessing it is an application bug.',
      ],
      code: [
        {
          label: 'The read',
          code: `GET /api/v1/projects/:id/instant/health          up / down / not configured, the host, and its last flap

npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant health -p <project>`,
        },
      ],
    },
    {
      heading: 'Where the data-model work lives',
      paragraphs: [
        'The tables, the queries, the app’s users and the realtime subscription are Instant’s own — the Instant CLI. This page is the platform’s connection to it; the modelling is not.',
      ],
      code: [
        {
          label: 'The handoff',
          code: `fidscript instant handoff`,
        },
      ],
    },
  ],
};
