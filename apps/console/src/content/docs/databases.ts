import type { DocPage } from './types';

export const databases: DocPage = {
  slug: 'databases',
  title: 'Databases',
  description:
    'The managed Postgres a project holds, and how an application reaches it.',
  group: 'Build',
  blocks: [
    {
      paragraphs: [
        'A project can hold managed Postgres. Making one is a named act: the platform creates the database and the user that may use only it, and writes the connection into the project’s environment, encrypted — so an application that reads its own environment finds where to reach its data, without anyone handing the address out.',
        'It is an explicit capability: the platform’s own data lives in the platform’s own database, and this one is the project’s.',
      ],
    },
    {
      heading: 'What the platform creates',
      table: {
        head: ['Thing', 'What it is'],
        rows: [
          ['The database', 'A Postgres database of its own, named after the project'],
          ['The user', 'A login that may reach only that database, a limit on its connections and a sixty-second cap on a single statement'],
          ['The variables', 'DATABASE_URL, DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD, written into the project’s environment'],
        ],
      },
      note: {
        kind: 'note',
        title: 'Two doors to the same database',
        body: 'The application’s door is the pooler — DATABASE_URL is the pooler’s address, and the pooler is what keeps a burst of connections from taking the database down. The platform’s own tools — the data screens, the migrations, the health checks — go in by the direct door, because the pooler will not carry them. When you ask the API for a connection, the direct door is what comes back, unless you say you want the pooler’s.',
      },
    },
    {
      heading: 'Reading it in an application',
      code: [
        {
          label: 'Node',
          code: `import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const { rows } = await pool.query('select now()');
await pool.end();`,
        },
      ],
    },
    {
      heading: 'The API',
      code: [
        {
          label: 'The database itself',
          code: `POST   /api/v1/projects/:id/databases                        make one: { name, environment?, maxConnections? }
GET    /api/v1/projects/:id/databases
GET    /api/v1/projects/:id/databases/:databaseId             what it is; the connection comes out stripped
GET    /api/v1/projects/:id/databases/:databaseId/connection  where to reach it: direct — or ?poolOnly=true, the pooler's
POST   /api/v1/projects/:id/databases/:databaseId/credentials/rotate   a new password, shown once
DELETE /api/v1/projects/:id/databases/:databaseId`,
        },
        {
          label: 'The data',
          code: `GET    /api/v1/databases/:databaseId/schema                the tables and their columns, kept warm
GET    /api/v1/databases/:databaseId/tables/:table/rows    a page of rows: ?where={"a":"b"}&limit=&page=
POST   /api/v1/databases/:databaseId/tables/:table/rows    one in
DELETE /api/v1/databases/:databaseId/tables/:table/rows    the ones the where takes out
POST   /api/v1/databases/:databaseId/query                 SQL of your own; the dangerous ones are refused, and it reads ten thousand rows at the most`,
        },
        {
          label: 'Backups',
          code: `POST   /api/v1/projects/:id/databases/:databaseId/backups                     start one
GET    /api/v1/projects/:id/databases/:databaseId/backups                     the ones made
POST   /api/v1/projects/:id/databases/:databaseId/backups/:backupId/restore   back from one — body: { backupId }`,
        },
      ],
    },
    {
      heading: 'Migrations',
      paragraphs: [
        'A migration is your own SQL, run as one transaction and recorded in the database’s own ledger — by name and by checksum, so a name that has run is not run twice under the same words, and a changed word under an old name is refused: it is a new name.',
        'What the migration does is what the SQL does. There is no diffing, no step back, and no data moved on its behalf; the SQL that comes down is the one that runs.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST /api/v1/databases/:databaseId/migrations/apply   { sql, name? }   — an unnamed one is named for its own time
GET  /api/v1/databases/:databaseId/migrations          the ledger, newest first`,
        },
      ],
    },
    {
      heading: 'Realtime on a table',
      paragraphs: [
        'A table may be watched: what changes in it is pushed to the project’s realtime bus as the change happens, so an application that is connected sees a row move the moment it moves.',
        'Watching is a matter of who is there. The watch is dropped on its own when no one is left to see it, and re-making it is the same act as making it — a table that has been watched is not broken by being watched again.',
      ],
      code: [
        {
          label: 'The API',
          code: `GET  /api/v1/databases/:databaseId/realtime                                the tables with a watch on them
POST /api/v1/databases/:databaseId/tables/:table/realtime/enable
POST /api/v1/databases/:databaseId/tables/:table/realtime/disable`,
        },
      ],
    },
    {
      heading: 'Backups and the way back',
      paragraphs: [
        'A backup is a copy of the whole database, made on demand, kept on the platform’s storage with the days you want it kept — and the days are what you asked for, not what is enforced: no one is sweeping the older ones away. The retention is a promise to keep, not a job running.',
      ],
      note: {
        kind: 'warning',
        title: 'A restore is a rebuild',
        body: 'Going back from a backup is not a careful merge. The database is cleared of what it has and built up again from the copy, so what the copy did not know is gone. Take a fresh backup before you go back, and know which one you are taking.',
      },
    },
    {
      heading: 'The data of an application',
      paragraphs: [
        'An application that needs realtime data, permissions and files does not need this — it needs the project’s backend, where Instant holds all of that.',
        'This is for the cases where a raw Postgres connection is what you actually want.',
      ],
    },
    {
      heading: 'Moving data into Instant — the admin token and the bulk import',
      paragraphs: [
        'A team coming from another backend needs two things the platform used not to offer: the credential its data plane runs on, and a bulk path into the tables. Both live on the project’s Instant app, and both are owner and admin only.',
        'The admin token is what the Instant CLI and the bulk import run on. It is the app’s full-privilege credential: it creates schema, writes permission rules and moves rows. The platform kept it encrypted and never showed it — until now.',
      ],
      code: [
        {
          label: 'The CLI — credential, shape, rows',
          code: `# the admin token, shown once (owner/admin only)
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant credentials -p <project>

# the app's shape, without its data: schema, attributes, permission rules
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant export-schema -p <project> -o far-side.json

# bulk import: one JSONL file, one row per line, resumable batches
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant import rows.jsonl -p <project> --batch 200

# the number an import is checked against (a paged read: a full page is a floor)
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant count user -p <project>`,
        },
        {
          label: 'The rows — two shapes, both resumable',
          code: `# a row with a stable id: an upsert — replaying the file is a no-op
{"entity":"user","id":"7f1c...","attrs":{"email":"j@x.test","name":"J"}}

# a row without an id: a create — the data plane assigns the id
{"entity":"user","attrs":{"email":"k@x.test","name":"K"}}

# or the native step vector, straight through
["update","user","7f1c-0000-4000-8000-000000000001",{"email":"j@x.test"},{"upsert":true}]`,
        },
      ],
      note: {
        kind: 'note',
        title: 'An import that stops is not an import that is lost',
        body: 'A row that carries an id is written as an upsert, so replaying the same file changes nothing it already wrote — that is the resumption: rerun with --from-line and it picks up where it stopped. A row without an id is a create, and a create has no address to replay at: a stopped run restarted from line 1 makes a second copy of it. Give migrated rows stable ids (their own ids, hashed) and the whole file becomes safe to replay end to end.',
      },
    },
    {
      heading: 'Rotating the data plane’s credential',
      paragraphs: [
        'Rotating the token replaces it: the old one keeps working for a window you set — an hour, the day, two days or four — and stops at the end of it. The window is what lets every machine that holds the old one be moved to the new one, one at a time, without the work going down in the middle of the move.',
      ],
      code: [
        {
          label: 'The CLI — rotate, with a window',
          code: `npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant rotate-token -p <project>
npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant rotate-token -p <project> --grace 4320   # three days`,
        },
      ],
    },
    {
      heading: 'From a terminal',
      code: [
        {
          label: 'The CLI',
          code: `fidscript databases list -p <project>
fidscript databases get <databaseId>
fidscript databases create <name> -p <project>`,
        },
        {
          label: 'The SDK — the screen’s whole reach',
          code: `const db = sdk.databases.database(databaseId);
await db.schema();                          the tables and their columns
await db.from('user').eq('email', 'j@x.test').select();
await db.query('select count(*) from user');
await db.applyMigration('create table invoices (…)', '2026-12-14-invoices');
await db.from('order').subscribe((change) => { /* the table, watched */ });
sdk.databases.backup(projectId, databaseId);      // and listBackups, restore, rotatePassword, getConnection`,
        },
      ],
      note: {
        kind: 'warning',
        title: 'Two rough edges, named',
        body: 'The terminal’s delete is not wired to its own argument — it hands the database’s id where the project’s is expected, so take a database away through the API or the SDK. And the SDK’s update is a take-out-then-put-in with the same key, not an UPDATE: an update with no key to match on is the whole table, and nothing else.',
      },
    },
  ],
};
