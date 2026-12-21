import type { DocPage } from './types';

export const templates: DocPage = {
  slug: 'templates',
  title: 'Templates',
  description:
    'A project’s own scaffolds — the files, and the placeholders, that a new application starts from.',
  group: 'Build',
  blocks: [
    {
      paragraphs: [
        'A template is a set of files with the values you will replace in them — the shape of an application, held as data. It is the thing you make once and start from many times: the starting point of a service, with its variables open.',
        'There is no catalogue the platform keeps. A template is yours — made by you in a project, and, when you say so, shared with the rest. The ones you can start from are the ones you made, and the ones that are open.',
      ],
    },
    {
      heading: 'What a template holds',
      code: [
        {
          label: 'The shape',
          code: `# the files, as data, with the places to fill
{
  "name": "a checkout service",
  "category": "services",
  "content": "[ { \"path\": \"src/index.ts\", \"content\": \"const port = {{PORT}}; …\" } ]",
  "variables": [ { "name": "PORT", "defaultValue": "8080" } ],
  "isPublic": false
}`,
        },
      ],
    },
    {
      heading: 'Starting from one',
      paragraphs: [
        'Two ways in. One makes the new application and hands you the files. The other goes on to build and ship it, as an archive on a branch of its own.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/projects/:id/templates/generate             the new application + its files, not yet shipped
POST /api/v1/projects/:id/templates/generate-and-deploy   the same, then built and shipped

# the body — which template, what the application is called, and the values
{ "templateId": "…", "name": "checkout-2", "variables": { "PORT": "9000" } }`,
        },
        {
          label: 'The CLI',
          code: `fidscript init <template> <name> -p <project>
# <template> is the template's id; the new application is built and shipped, and the
# answer is its project and its first deployment.`,
        },
      ],
    },
    {
      heading: 'The rest of the shelf',
      code: [
        {
          label: 'The API',
          code: `POST   /api/v1/projects/:id/templates                  one of your own
GET    /api/v1/projects/:id/templates                  yours, and the ones that are open
GET    /api/v1/projects/:id/templates/categories
PATCH  /api/v1/projects/:id/templates/:templateId       yours only
DELETE /api/v1/projects/:id/templates/:templateId       yours only`,
        },
      ],
      note: {
        kind: 'note',
        title: 'What the CLI passes',
        body: 'The CLI’s init starts from the template but sends no values of its own, so a place to fill comes back empty. The values go in through the API and the SDK, which is where a scaffold is filled properly.',
      },
    },
    {
      heading: 'The one that ships',
      note: {
        kind: 'note',
        title: 'The application it makes',
        body: 'An application started from a template is a plain one, called “made from this template”, and the one that ships is read into the new application’s own storage before it is built — so that storage has to be there first. Yours is yours to change; one that is open is read to everyone, and changed by the one who made it.',
      },
    },
  ],
};
