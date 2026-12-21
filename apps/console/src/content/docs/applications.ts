import type { DocPage } from './types';

export const applications: DocPage = {
  slug: 'applications',
  title: 'Applications',
  description:
    'The services that live on the platform, and the ones the operator can add.',
  group: 'Platform',
  blocks: [
    {
      paragraphs: [
        'Some services are the platform itself — the deployment engine, the mail server — always there, and not something you install. The rest are add-ons that the operator adds to the machine when the work needs them: a messaging connection, the data plane, the package registry, the observability stack, the registry the built images are pushed to.',
        'Each shows up in the catalogue with where its own console lives — a subdomain of the platform — and whether it is on the machine now.',
      ],
    },
    {
      heading: 'The catalogue',
      code: [
        {
          label: 'The API and the CLI',
          code: `GET /api/v1/applications                       the whole catalogue, with “is this on the machine”
GET /api/v1/applications/package-manager        the private npm registry: its address, its open packages

fidscript applications list                       the catalogue, tagged (core) / (installed) / (installable)
fidscript applications install <id>               start the install, in the background
fidscript applications status [<id>]               what it did, or is doing`,
        },
      ],
    },
    {
      heading: 'Adding one',
      paragraphs: [
        'An install is the operator’s act, not the application’s: it runs the machine’s own installer for that add-on, in the background, and the answer is a job to watch, not a result. The one that lands is recorded on the machine, and the add-on’s own address is published.',
      ],
      code: [
        {
          label: 'The install, and the one that lands',
          code: `POST /api/v1/applications/:id/install          → { install: { status: "running", … } }
GET  /api/v1/applications/installs             the jobs, newest first
GET  /api/v1/applications/:id/install          the last one for that add-on`,
        },
      ],
      note: {
        kind: 'note',
        title: 'What “installed” means',
        body: 'It is read two ways, and either one says so: the installer’s own record, and the containers the machine actually runs. An add-on whose containers are up is read as installed even when the record is not, and the older names the machine may carry are read too.',
      },
    },
    {
      heading: 'The package manager, on its own',
      paragraphs: [
        'One add-on is the private npm registry the platform publishes to. It has its own address and its own token page, and the open packages are the ones anyone may see; the rest are one token away. The registry’s scopes say which are open to the anonymous reader and which need the token.',
      ],
      code: [
        {
          label: 'The registry’s surface',
          code: `GET  /api/v1/applications/package-manager               its address, its token page, its open packages
GET  /api/v1/applications/package-manager/scopes         the scopes, and which the anonymous reader may see
POST /api/v1/applications/package-manager/scopes/access  which are open (the platform’s own act)`,
        },
      ],
      note: {
        kind: 'note',
        title: 'Two shelves that are not one',
        body: 'The catalogue of services that live on the machine, and the marketplace of things people have shared — skills, templates, integrations — are two different shelves. The one here is what runs; the marketplace is what is shared.',
      },
    },
  ],
};
