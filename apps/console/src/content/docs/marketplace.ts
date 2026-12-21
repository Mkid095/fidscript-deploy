import type { DocPage } from './types';

export const marketplace: DocPage = {
  slug: 'marketplace',
  title: 'The marketplace',
  description:
    'What people share — the skills, templates, and integrations — and how a piece of it earns its place.',
  group: 'Platform',
  blocks: [
    {
      paragraphs: [
        'The marketplace is the shelf of things people have shared: a skill, a template, an integration. It is not the catalogue of services that run on the machine — that is the applications page. This is what the community puts up, and what a platform reviewer looks over before it is on.',
      ],
    },
    {
      heading: 'The shelf',
      code: [
        {
          label: 'Reading it',
          code: `GET /api/v1/marketplace?type=&category=&search=&sort=downloads|rating|recent
GET /api/v1/marketplace/featured
GET /api/v1/marketplace/categories
GET /api/v1/marketplace/:slug            one, and its newest reviews`,
        },
      ],
    },
    {
      heading: 'Putting something on',
      paragraphs: [
        'A piece goes up as pending, and stays pending until the platform’s reviewer looks over it. Until then it is yours to change, and to the rest of the world it is not there.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/marketplace/submit              a skill, a template, or an integration — pending
GET  /api/v1/marketplace/my/submissions      the ones you put up
PATCH /api/v1/marketplace/items/:id          while it is still yours

# the reviewer's
POST /api/v1/marketplace/items/:id/approve
POST /api/v1/marketplace/items/:id/reject
POST /api/v1/marketplace/items/:id/featured   { "featured": true }
POST /api/v1/marketplace/items/:id/verify     mark the one the author stands behind`,
        },
      ],
    },
    {
      heading: 'The marks it carries',
      code: [
        {
          label: 'Reviews and the count',
          code: `POST /api/v1/marketplace/:slug/reviews       one a person, and only one: { "rating", "title?", "content?" }
POST /api/v1/marketplace/:slug/download       the number that goes up with the one who takes it`,
        },
      ],
      note: {
        kind: 'note',
        title: 'What the marks mean',
        body: 'The rating is the average of the reviews that are there, counted as they land. “Verified” is the one the author stands behind, and “featured” is the one the platform holds up. A mark is only as good as the look the reviewer gave it.',
      },
    },
  ],
};
