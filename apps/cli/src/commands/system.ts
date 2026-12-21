/**
 * CLI commands — system (the machine's own resources: disk + containers).
 *
 * Operator verbs for "what is the VPS doing and can I reclaim space":
 * - `system space` — root filesystem + Docker per-category usage, incl. what
 *   is honestly reclaimable.
 * - `system reclaim [--deep]` — run the platform's safe (or deep) reclaim.
 *   Volumes and running containers are never touched.
 * - `system containers` — the containers a project is running.
 *
 * space/reclaim hit the API's `system` surface (PlatformAdminGuard — a
 * platform-admin key is required); containers is project-scoped. Mirrors
 * GET/POST /api/v1/system/space[/-reclaim] and sdk.observability.containers.
 */
import { Command } from 'commander';
import {
  CliContext,
  die,
  loadSdk,
  printTable,
  confirmDelete,
} from './domains-helpers';
import { rawClient } from './cli-runtime-helpers';

export type { CliContext };

function human(n: number): string {
  if (!n || Number.isNaN(n)) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

interface SpaceReport {
  disk: { used: number; total: number; usedPercent: number };
  docker: Record<string, { total: number; reclaimable: number }>;
  at?: string;
}

export function registerSystemCommands(program: Command, ctx: CliContext): void {
  const system = new Command('system');
  const cfg = ctx.loadConfig();
  const output = (o?: { output?: string }) =>
    o?.output ?? ((program.opts().output as string | undefined) ?? cfg.outputFormat ?? 'table');

  system
    .command('space')
    .description('Disk + Docker space on the machine (reclaimable shown honestly)')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (opts: { output?: string }) => {
      const client = await rawClient(ctx);
      try {
        const res = (await client.get('/api/v1/system/space')) as unknown as SpaceReport;
        if (opts.output === 'json') {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(`Disk ${res.disk ? `${human(res.disk.used)} / ${human(res.disk.total)} (${res.disk.usedPercent}%)` : '—'}`);
        for (const [name, cat] of Object.entries(res.docker ?? {})) {
          console.log(`  ${name.padEnd(14)} ${human(cat.total)}${cat.reclaimable ? `  (reclaimable: ${human(cat.reclaimable)})` : ''}`);
        }
      } catch (e) {
        const msg = (e as Error).message;
        die(
          /403|Forbidden|platform/i.test(msg)
            ? `Space report requires a platform-admin key: ${msg}`
            : `Space report failed: ${msg}`,
        );
      }
    });

  system
    .command('reclaim')
    .description('Reclaim disk space (safe by default; --deep also clears the build cache + unused images). Never touches volumes or running containers.')
    .option('--deep', 'Deep mode: reclaim safe + entire build cache + unused images of any age')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (opts: { deep?: boolean; yes?: boolean }) => {
      if (!opts.yes && !(await confirmDelete(`Reclaim disk space (mode: ${opts.deep ? 'deep' : 'safe'})? [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      const client = await rawClient(ctx);
      const mode = opts.deep ? 'deep' : 'safe';
      try {
        const res = (await client.post('/api/v1/system/space/reclaim', { mode })) as unknown as {
          reclaimedBytes?: number;
          steps?: string[];
          report?: SpaceReport;
        };
        console.log(`✓ Reclaimed ${human(res.reclaimedBytes ?? 0)} (mode: ${mode})`);
        for (const s of res.steps ?? []) console.log(`  - ${s}`);
        if (res.report?.disk) {
          console.log(`  disk now ${human(res.report.disk.used)} / ${human(res.report.disk.total)} (${res.report.disk.usedPercent}%)`);
        }
      } catch (e) {
        const msg = (e as Error).message;
        die(
          /403|Forbidden|platform/i.test(msg)
            ? `Reclaim requires a platform-admin key: ${msg}`
            : `Reclaim failed: ${msg}`,
        );
      }
    });

  system
    .command('containers')
    .description('The containers a project is running (its log streams, by name)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const names = await sdk.observability.containers(projectId);
        await printTable((names ?? []).map((n) => ({ container: n })), output(opts));
      } catch (e) {
        die(`List containers failed: ${(e as Error).message}`);
      }
    });

  program.addCommand(system);
}
