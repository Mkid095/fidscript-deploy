/**
 * CLI commands — observability.
 *
 * What the project's app was asked, and what it said: the edge's request
 * log (method, path, status, duration — the failures pulled out), and the
 * app's own container logs. The debugger's record of where the app failed.
 *
 * Mirrors sdk.observability.* methods; follows the patterns in
 * deployments.ts — a project id is required, and the reads are bounded so
 * one command never drowns the terminal.
 */
import { Command } from 'commander';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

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
  if (!ctx.apiUrl)
    die('No API URL configured — set FIDScript_API_URL env var or run: fidscript configure');
  const apiKey = ctx.getApiKey() ?? die('Not logged in');
  const { createFidscript } = require('@fidscript-deploy/sdk');
  return createFidscript({ apiKey, baseURL: ctx.apiUrl });
}

export function registerObservabilityCommands(
  program: Command,
  ctx: CliContext,
): void {
  const obs = program.command('observability').description(
    'The project’s request record and app logs, read from the machine',
  );
  const cfg = ctx.loadConfig();

  const projectOpt = (cmd: Command) =>
    cmd.option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '');

  // ── requests: the summary ──────────────────────────────────────────
  projectOpt(
    obs.command('requests').description(
      'What the project’s app was asked: total, by status class, by method, route stats, recent failures',
    ),
  )
    .option('--since <minutes>', 'The window, in minutes', '60')
    .option('--json', 'The raw overview, not the human view')
    .action(async (opts: { project?: string; since: string; json?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const overview = await sdk.observability.requests(projectId, {
          sinceMinutes: Number(opts.since) || 60,
        });
        if (opts.json) {
          console.log(JSON.stringify(overview, null, 2));
          return;
        }
        const failures = (overview.byStatus['5xx'] ?? 0) + (overview.byStatus['4xx'] ?? 0);
        console.log(`Window: last ${overview.sinceMinutes}m · ${overview.total} requests`);
        console.log(
          `Status: 2xx ${overview.byStatus['2xx'] ?? 0} · 3xx ${overview.byStatus['3xx'] ?? 0} · 4xx ${overview.byStatus['4xx'] ?? 0} · 5xx ${overview.byStatus['5xx'] ?? 0}`,
        );
        const methods = Object.entries(overview.byMethod)
          .map(([m, n]) => `${m} ${n}`)
          .join(' · ');
        if (methods) console.log(`Methods: ${methods}`);
        console.log(`Speed: avg ${overview.avgMs}ms · p95 ${overview.p95Ms}ms`);
        if (overview.hosts.length > 0)
          console.log(`Hosts: ${overview.hosts.join(', ')}`);
        if (overview.topRoutes.length > 0) {
          console.log('\nTop routes:');
          for (const r of overview.topRoutes) {
            console.log(
              `  ${r.method} ${r.path} — ${r.count} req · ${r.errors} failed · avg ${r.avgMs}ms`,
            );
          }
        }
        if (failures > 0)
          console.log(`\n${failures} request${failures === 1 ? '' : 's'} failed in the window — run 'fidscript observability failures' to read them.`);
      } catch (e) {
        die(`Requests read failed: ${(e as Error).message}`);
      }
    });

  // ── failures: the individual failed requests ──────────────────────
  projectOpt(
    obs.command('failures').description(
      'The individual requests that failed, newest first — where the app broke',
    ),
  )
    .option('--since <minutes>', 'The window, in minutes', '60')
    .option('--limit <n>', 'How many to read', '50')
    .option('--method <m>', 'Only one method’s traffic', '')
    .option('--json', 'The raw events, not the human view')
    .action(async (opts: { project?: string; since: string; limit: string; method: string; json?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res = await sdk.observability.requestEvents(projectId, {
          sinceMinutes: Number(opts.since) || 60,
          limit: Number(opts.limit) || 50,
          minStatus: 400,
          method: opts.method || undefined,
        });
        if (opts.json) {
          console.log(JSON.stringify(res.events, null, 2));
          return;
        }
        if (res.events.length === 0) {
          console.log('No failed requests in the window.');
          return;
        }
        for (const e of res.events) {
          console.log(
            `${e.at}  ${e.method.padEnd(6)} ${e.status} ${e.path}  (${Math.round(e.durationMs)}ms)  ${e.host}`,
          );
        }
        console.log(`\n${res.events.length} failure${res.events.length === 1 ? '' : 's'}, newest first.`);
      } catch (e) {
        die(`Failures read failed: ${(e as Error).message}`);
      }
    });

  // ── logs: the app’s own container logs ────────────────────────────
  projectOpt(
    obs.command('logs').description(
      'The project’s app logs, newest first, one line at a time with the container it came from',
    ),
  )
    .option('--since <minutes>', 'The window, in minutes', '60')
    .option('--limit <n>', 'How many lines to read', '60')
    .option('-c, --container <name>', 'Only one container’s stream', '')
    .option('--json', 'The raw lines, not the human view')
    .action(async (opts: { project?: string; since: string; limit: string; container: string; json?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res = await sdk.observability.logs(projectId, {
          sinceMinutes: Number(opts.since) || 60,
          limit: Number(opts.limit) || 60,
          container: opts.container || undefined,
        });
        if (opts.json) {
          console.log(JSON.stringify(res.lines, null, 2));
          return;
        }
        if (res.containers.length > 0)
          console.log(`Containers: ${res.containers.join(', ')}\n`);
        if (res.lines.length === 0) {
          console.log('No log lines in the window.');
          return;
        }
        for (const l of res.lines) {
          console.log(`${l.at}  ${l.container}  ${l.line}`);
        }
      } catch (e) {
        die(`Logs read failed: ${(e as Error).message}`);
      }
    });

  // ── containers: the project’s log streams, by name ────────────────
  projectOpt(
    obs.command('containers').description('The containers the project is running — its log streams'),
  )
    .option('--json', 'The raw list')
    .action(async (opts: { project?: string; json?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const containers = await sdk.observability.containers(projectId);
        if (opts.json) {
          console.log(JSON.stringify(containers, null, 2));
          return;
        }
        if (containers.length === 0) {
          console.log('The project has no running containers — nothing to log.');
          return;
        }
        for (const c of containers) console.log(c);
      } catch (e) {
        die(`Containers read failed: ${(e as Error).message}`);
      }
    });
}
