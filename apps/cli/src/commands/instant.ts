/**
 * CLI commands — Instant (the project's data plane).
 *
 * Mirrors sdk.instant.* methods. An application's tables, users and
 * permissions live in its Instant app; this is how an operator provisions
 * one and reads its address.
 *
 * The data-model work (schema, InstaQL, app users, realtime) belongs to the
 * `instantself` CLI — this command family only manages the platform's
 * connection to the data plane. `fidscript instant handoff` says so and
 * hands the operator to the right tool, with an install command when
 * `instantself` is missing.
 */
import { Command } from 'commander';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

import { findHandoff, printHandoff } from './handoff-guides';

export interface CliContext {
  apiUrl: string | undefined;
  getApiKey(): string | undefined;
  loadConfig(): { apiUrl?: string; outputFormat?: string; currentProject?: string };
}

function die(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

async function loadSdk(ctx: CliContext) {
  if (!ctx.apiUrl) die('No API URL configured — set FIDScript_API_URL env var or run: fidscript configure');
  const apiKey = ctx.getApiKey() ?? die('Not logged in');
  const { createFidscript } = require('@fidscript-deploy/sdk');
  return createFidscript({ apiKey, baseURL: ctx.apiUrl });
}

/** The data plane's own state, human-readable. */
function printDataPlane(
  dataPlane:
    | {
        status: string;
        publicApiHost?: string;
        lastFlapAt?: string | null;
        observingSince?: string;
        container?: { name?: string; running: boolean; restarts: number; startedAt: string | null };
      }
    | undefined,
): void {
  if (!dataPlane) return;
  const label =
    dataPlane.status === 'up' ? 'up' : dataPlane.status === 'down' ? 'DOWN' : 'not configured';
  console.log(`\nData plane: ${label}`);
  if (dataPlane.publicApiHost) console.log(`Host:      ${dataPlane.publicApiHost}`);
  if (dataPlane.container) {
    const c = dataPlane.container;
    console.log(
      `Container: ${c.name ?? c.running} — running=${c.running}, restarts=${c.restarts}` +
        (c.startedAt ? `, since ${c.startedAt}` : ''),
    );
  }
  if (dataPlane.lastFlapAt) {
    console.log(`Last flap: ${dataPlane.lastFlapAt}`);
  } else {
    console.log(`Last flap: none recorded since the platform started observing`);
  }
}

export function registerInstantCommands(program: Command, ctx: CliContext): void {
  const instant = new Command('instant');
  instant.description("The project's Instant data plane — connection only; data-model work lives in `instantself`");
  const cfg = ctx.loadConfig();

  // A bare `fidscript instant` says up front which tool owns the data-model
  // work, and how to get it when it is missing.
  instant
    .command('handoff')
    .description('Point at the tool that owns InstantDB data-model work, and how to install it')
    .action(() => {
      const guide = findHandoff('instantself');
      if (Array.isArray(guide)) die('No handoff for "instantself" yet');
      printHandoff(guide);
    });

  instant
    .command('status')
    .description("Show the project's Instant app, and whether Instant is available")
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res = await sdk.instant.get(projectId);
        if (!res.available) {
          console.log('Instant is not connected — the platform holds no superuser token.');
          return;
        }
        if (!res.app) {
          console.log('This project has no Instant app yet.');
          console.log(`Provision one with: fidscript instant provision -p ${projectId}`);
          return;
        }
        console.log(`App ID:   ${res.app.appId}`);
        console.log(`Title:   ${res.app.title}`);
        console.log(`Status:  ${res.app.status}`);
        console.log(`Created: ${res.app.createdAt}`);
        console.log(`Console: ${res.dashboardUrl}`);
        printDataPlane(res.dataPlane);
        console.log(`\nSchema, InstaQL and app-users work: fidscript instant handoff`);
      } catch (e) {
        die(`Status failed: ${(e as Error).message}`);
      }
    });

  // The data plane's own health, for an app to check: up/down, the host,
  // and the last flap. This is what turns "the sign-in route is 500ing"
  // into "the data plane dropped at T".
  instant
    .command('health')
    .description("The Instant data plane's own state: up/down, the host, and its last flap")
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--json', 'The raw read, not the human view')
    .action(async (opts: { project?: string; json?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const health = await sdk.instant.dataPlaneHealth(projectId);
        if (opts.json) {
          console.log(JSON.stringify(health, null, 2));
          return;
        }
        printDataPlane(health);
      } catch (e) {
        die(`Health read failed: ${(e as Error).message}`);
      }
    });

  instant
    .command('provision')
    .description("Provision the project's Instant app")
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-t, --title <title>', "The app's title (the project's name by default)")
    .action(async (opts: { project?: string; title?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const app = await sdk.instant.provision(projectId, opts.title);
        console.log(`Provisioned Instant app ${app.appId}`);
        console.log(`Title: ${app.title}`);
      } catch (e) {
        die(`Provision failed: ${(e as Error).message}`);
      }
    });

  instant
    .command('config')
    .description('Show what a deployed application needs to reach its data plane')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const config = await sdk.instant.clientConfig(projectId);
        console.log('The deployment carries these already — this is what they are:');
        console.log(`  INSTANT_APP_ID       = ${config.appId}`);
        console.log(`  INSTANT_API_URI      = ${config.apiHost}`);
        console.log(`  INSTANT_WS_URI       = ${config.apiHost.replace(/^http/, 'ws')}/runtime/session`);
        console.log(`  INSTANT_STORAGE_URI  = ${config.apiHost}`);
        console.log(`  INSTANT_DASH_URI     = ${config.dashboardUrl}`);
      } catch (e) {
        const msg = (e as Error).message;
        // A project without an app is the common case, not an error to shout about.
        if (/no instant app|not found|404|provision/i.test(msg)) {
          die(`This project has no Instant app yet — provision one first:\n  fidscript instant provision -p ${projectId}`);
        }
        die(`Config read failed: ${msg}`);
      }
    });

  instant
    .command('delete')
    .description("Delete the project's Instant app and everything in it")
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--yes', 'Do not ask for confirmation')
    .action(async (opts: { project?: string; yes?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      if (!opts.yes) {
        console.log(
          'This deletes the Instant app and everything in it — its tables, its users and\n' +
            'its permission rules. It cannot be undone.',
        );
        const answer = await new Promise<string>((resolve) => {
          const rl = require('readline').createInterface({
            input: process.stdin, output: process.stdout,
          });
          rl.question('Delete it? [y/N]: ', resolve);
        });
        if (answer.trim().toLowerCase() !== 'y') {
          console.log('Left alone.');
          return;
        }
      }
      try {
        await sdk.instant.unlink(projectId);
        console.log('Deleted.');
      } catch (e) {
        die(`Delete failed: ${(e as Error).message}`);
      }
    });

  // The operator's half of the data-plane credential: the admin token,
  // shown once, and its rotation. The Instant CLI and the bulk import both
  // run on it, and the platform never displayed it — until now.
  instant
    .command('credentials')
    .description('Show the app admin token, once (owner/admin only) — the credential the Instant CLI and bulk import run on')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--json', 'The raw response, not the human view')
    .action(async (opts: { project?: string; json?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res = await (sdk.instant as any).revealAdminToken(projectId);
        if (opts.json) { console.log(JSON.stringify(res, null, 2)); return; }
        console.log(`App:     ${res.appId}`);
        console.log(`Token:   ${res.adminToken}`);
        console.log('');
        console.log('Shown once, in this output only — store it where your secret store lives.');
      } catch (e) { die(`Credentials read failed: ${(e as Error).message}`); }
    });

  instant
    .command('rotate-token')
    .description('Replace the app admin token (owner/admin only) — the old one keeps working on this platform\'s routes for a grace window')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--grace <minutes>', 'How long the old token stays accepted here (default from the platform; 0 = none)')
    .option('--json', 'The raw response, not the human view')
    .action(async (opts: { project?: string; grace?: string; json?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      const graceMinutes = opts.grace === undefined ? undefined : parseInt(opts.grace, 10);
      try {
        const res = await (sdk.instant as any).rotateAdminToken(projectId, graceMinutes);
        if (opts.json) { console.log(JSON.stringify(res, null, 2)); return; }
        console.log(`New token:  ${res.adminToken}`);
        console.log(`Old token:  ${res.previousToken.slice(0, 8)}…`);
        if (res.graceMinutes > 0 && res.graceUntil) {
          console.log(`Grace:      the old token still answers on this platform's routes (import, count, CLI) until ${res.graceUntil} (${res.graceMinutes}m)`);
        } else {
          console.log(`Grace:      none — the old token is dead everywhere from this moment`);
        }
        console.log('Update every credential that still holds the old one — deployed application env, the Instant CLI login — before the window closes.');
      } catch (e) { die(`Rotation failed: ${(e as Error).message}`); }
    });

  // The first half of a migration: the app's shape, without its data — the
  // schema, the attribute table and the permission rules, to recreate the
  // far side from.
  instant
    .command('export-schema')
    .description("The app's schema, attribute table and permission rules (JSON) — recreate the far side from this")
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-o, --out <path>', 'Write the JSON to a file instead of stdout')
    .action(async (opts: { project?: string; out?: string }) => {
      const { writeFileSync } = await import('fs');
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res = await (sdk.instant as any).exportSchema(projectId);
        const text = JSON.stringify(res, null, 2);
        if (opts.out) {
          writeFileSync(opts.out, text);
          console.log(`Schema written to ${opts.out}`);
        } else {
          console.log(text);
        }
      } catch (e) { die(`Schema export failed: ${(e as Error).message}`); }
    });

  // The bulk path between the world and the project's tables.
  //
  // `import` takes a JSONL file — one row per line, each line a
  // `{"op":"insert"|"update","entity":"user","attrs":{…}}` — and moves it
  // in batches. A batch is one call; when one fails (a rate limit, a
  // missing attribute the schema does not have yet), the file is not lost:
  // the command records the failing line and stops, and the same file,
  // again, resumes — a write is idempotent per row id.
  instant
    .command('import <file>')
    .description('Bulk-import rows into the app from a JSONL file (JSON per line), in resumable batches')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--batch <n>', 'Rows per call', '200')
    .option('--pause <ms>', 'Pause between batches — Instant rate-limits transacts', '500')
    .option('--from-line <n>', 'Resume: start at this line number (1-based, inclusive)', '1')
    .option('--dry-run', 'Parse and count only; write nothing')
    .action(async (file: string, opts: { project?: string; batch?: string; pause?: string; fromLine?: string; dryRun?: boolean }) => {
      const { readFileSync, writeFileSync } = await import('fs');
      const { basename } = await import('path');
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      const batch = Math.max(1, parseInt(opts.batch ?? '200', 10));
      const pause = Math.max(0, parseInt(opts.pause ?? '500', 10));
      const fromLine = Math.max(1, parseInt(opts.fromLine ?? '1', 10));

      let raw: string;
      try {
        raw = readFileSync(file, 'utf8');
      } catch {
        die(`Cannot read ${file}`);
      }
      // A line is one of two shapes, both of which the import accepts:
      //   the native Instant admin step vector  ["update","user","<uuid>",{…},{"upsert":true}]
      //   or a plain row object { "entity":"user","id":"<uuid>","attrs":{…} }
      //     (no id → a create; with an id → an upsert, so replaying the
      //      same file is idempotent and a stopped import resumes)
      const lines = raw.split('\n').filter((l) => l.trim());
      const steps: unknown[][] = [];
      let parsed = 0;
      for (let i = fromLine - 1; i < lines.length; i++) {
        let row: unknown;
        try { row = JSON.parse(lines[i]); } catch { die(`Line ${i + 1} is not JSON: ${lines[i].slice(0, 80)}`); }
        if (Array.isArray(row)) {
          if (row.length < 2 || typeof row[0] !== 'string' || typeof row[1] !== 'string') {
            die(`Line ${i + 1} is not a step vector — expected ["update"|"create"|"merge"|"link"|"unlink"|"delete","entity",…]`);
          }
          steps.push(row as unknown[]);
        } else {
          const obj = row as Record<string, unknown>;
          const entity = obj.entity;
          if (typeof entity !== 'string') {
            die(`Line ${i + 1} has no entity — format is {"entity":"user","id":"<uuid>","attrs":{…}} or the native step vector`);
          }
          const attrs = (obj.attrs ?? {}) as Record<string, unknown>;
          const id = obj.id ?? obj.eid ?? null;
          // An update needs an id to point at; without one the row is a
          // create (the data plane assigns the id). With an id it is an
          // upsert — the resumption: replaying the row changes nothing.
          const op: 'create' | 'update' = obj.op === 'create' || !id ? 'create' : 'update';
          if (id !== null && typeof id !== 'string') {
            die(`Line ${i + 1} has an id that is not a string`);
          }
          // An id with an update is an upsert: that is the resumption —
          // replaying the same row changes nothing.
          const step = id
            ? [op, entity, id, attrs, { upsert: op === 'update' }]
            : [op, entity, attrs];
          steps.push(step);
        }
        parsed++;
      }

      if (opts.dryRun) {
        console.log(`${parsed} rows ready from line ${fromLine} of ${lines.length}. Nothing written.`);
        return;
      }

      console.log(`Importing ${parsed} rows in batches of ${batch} (${pause}ms pause)…`);
      let done = 0;
      let failedAt: { line: number; error: string } | null = null;
      for (let i = 0; i < steps.length; i += batch) {
        const chunk = steps.slice(i, i + batch);
        try {
          const res = await (sdk.instant as any).importRows(projectId, chunk);
          done += res.steps;
          if ((i + batch) % Math.max(batch * 5, 500) < batch) {
            console.log(`  ${done}/${steps.length} written…`);
          }
        } catch (e) {
          failedAt = { line: fromLine - 1 + i, error: (e as Error).message };
          break;
        }
        if (pause > 0 && i + batch < steps.length) {
          await new Promise((r) => setTimeout(r, pause));
        }
      }

      if (failedAt) {
        const statePath = file + '.resume';
        writeFileSync(
          statePath,
          JSON.stringify({
            file: basename(file),
            nextLine: failedAt.line + 1,
            writtenBefore: done,
            error: failedAt.error,
            resumeCommand: `fidscript instant import ${basename(file)} -p ${projectId} --from-line ${failedAt.line + 1}`,
          }, null, 2),
        );
        console.log(`Stopped at line ${failedAt.line + 1} after ${done} rows: ${failedAt.error}`);
        console.log(`Resume: ${`fidscript instant import ${basename(file)} -p ${projectId} --from-line ${failedAt.line + 1}`}`);
      } else {
        console.log(`Done — ${done} rows written to ${basename(file)}.`);
        console.log('Check the totals: fidscript instant count <entity> -p ' + projectId);
      }
    });

  // The far side of an import: how many rows one entity holds now. The
  // read is paged with a limit, so a full page answers as a floor — the
  // result says which it is.
  instant
    .command('count <entity>')
    .description("How many rows an entity holds — the import's target number (a paged read: a full page is a floor)")
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--limit <n>', 'The page size the count is read at', '100000')
    .action(async (entity: string, opts: { project?: string; limit?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      const limit = parseInt(opts.limit ?? '100000', 10);
      try {
        const res = await (sdk.instant as any).countEntity(projectId, entity, undefined, limit);
        console.log(`${entity}: ${res.count}${res.complete ? '' : ` (a floor — the page of ${limit} was full)`}`);
      } catch (e) { die(`Count read failed: ${(e as Error).message}`); }
    });

  program.addCommand(instant);
}
