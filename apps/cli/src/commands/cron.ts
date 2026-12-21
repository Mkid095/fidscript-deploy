/**
 * CLI commands — cron (scheduled jobs).
 * Mirrors sdk.cron.* methods.
 */
import { Command } from 'commander';
import {
  CliContext,
  die,
  loadSdk,
  printTable,
  confirm,
} from './cron-helpers';
import {
  parseCronSchedule,
  validateCronName,
  validateOptionalUrl,
  parseEnabledFlag,
} from './cron-validate';

export { die, loadSdk };
export type { CliContext };

/**
 * Collect a repeatable option (commander passes the accumulated array in).
 */
function collect(val: string, prev: string[]): string[] {
  return prev.concat([val]);
}

/**
 * Parse `--header K=V` values into the `{ key, value }[]` shape the API
 * stores. A token with no `=` is a header with an empty value.
 */
function parseHeaders(raw: string[] | undefined): { key: string; value: string }[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  return raw.map((entry) => {
    const idx = entry.indexOf('=');
    if (idx === -1) return { key: entry, value: '' };
    return { key: entry.slice(0, idx), value: entry.slice(idx + 1) };
  });
}

export function registerCronCommands(program: Command, ctx: CliContext): void {
  const cronCmd = new Command('cron');
  const cfg = ctx.loadConfig();
  const output = (program.opts().output as string) ?? cfg.outputFormat ?? 'table';

  cronCmd
    .command('list')
    .description('List cron jobs in a project')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const jobs = (await sdk.cron.list(projectId)) as unknown as Array<Record<string, unknown>>;
        const rows = jobs.map((j) => ({
          id: typeof j.id === 'string' ? j.id.slice(0, 12) : '',
          name: String(j.name ?? ''),
          schedule: String(j.cronExpression ?? ''),
          enabled: j.enabled ? '✓' : '✗',
          lastRun: j.lastRunAt ? new Date(String(j.lastRunAt)).toLocaleString() : '—',
          nextRun: j.nextRunAt ? new Date(String(j.nextRunAt)).toLocaleString() : '—',
        }));
        await printTable(rows, output);
      } catch (e) { die(`List failed: ${(e as Error).message}`); }
    });

  cronCmd
    .command('get <jobId>')
    .description('Get a cron job by ID')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (jobId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const j = (await sdk.cron.get(projectId, jobId)) as unknown as Record<string, unknown>;
        const fields: Array<[string, unknown]> = [
          ['Name', j.name], ['ID', j.id], ['Schedule', j.cronExpression],
          ['Timezone', j.timezone], ['Enabled', j.enabled ? '✓' : '✗'], ['State', j.state],
          ['Endpoint', j.endpoint ?? '—'], ['Method', j.httpMethod ?? 'POST'],
          ['Headers', Array.isArray(j.httpHeaders) && j.httpHeaders.length
            ? (j.httpHeaders as Array<{ key: string; value: string }>).map((h) => `${h.key}=***`).join(', ')
            : '—'],
          ['Function ID', j.functionId ?? '—'],
          ['Last run', j.lastRunAt ?? '—'], ['Next run', j.nextRunAt ?? '—'],
        ];
        for (const [k, v] of fields) console.log(`${k.padEnd(12)} ${String(v ?? '')}`);
      } catch (e) { die(`Get failed: ${(e as Error).message}`); }
    });

  cronCmd
    .command('create <name> <schedule>')
    .description('Create a cron job')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--url <url>', 'HTTP endpoint to invoke')
    .option('-H, --header <K=V>', 'Header to send on each fire (repeatable, e.g. -H "CRON_SECRET=x")', collect, [])
    .option('--method <verb>', 'HTTP method for the endpoint (default POST)')
    .option('--enabled', 'Enable the job immediately')
    .action(async (name: string, schedule: string, opts: { project?: string; url?: string; header?: string[]; method?: string; enabled?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const parsed = parseCronSchedule(schedule);
      const validatedName = validateCronName(name);
      const endpoint = validateOptionalUrl(opts.url);
      const httpHeaders = parseHeaders(opts.header);
      try {
        const j = (await sdk.cron.create(projectId, {
          name: validatedName,
          cronExpression: parsed.raw,
          endpoint,
          ...(httpHeaders ? { httpHeaders } : {}),
          ...(opts.method ? { httpMethod: opts.method } : {}),
          enabled: !!opts.enabled,
        })) as unknown as Record<string, unknown>;
        console.log(`✓ Created cron job ${String(j.id ?? '')}: ${String(j.name ?? '')} (${String(j.cronExpression ?? '')})`);
        if (httpHeaders) console.log(`  ${httpHeaders.length} header(s) will be sent on each fire`);
      } catch (e) { die(`Create failed: ${(e as Error).message}`); }
    });

  cronCmd
    .command('update <jobId>')
    .description('Update a cron job')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--name <name>', 'New name')
    .option('--schedule <schedule>', 'New cron expression')
    .option('--url <url>', 'New HTTP endpoint to invoke')
    .option('-H, --header <K=V>', 'Header to send on each fire (repeatable); replaces the stored set', collect, [])
    .option('--method <verb>', 'HTTP method for the endpoint')
    .option('--enabled <true|false>', 'Enable/disable')
    .action(async (jobId: string, opts: { project?: string; name?: string; schedule?: string; url?: string; header?: string[]; method?: string; enabled?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const data: Record<string, unknown> = {};
      if (opts.name) data.name = validateCronName(opts.name);
      if (opts.schedule) data.cronExpression = parseCronSchedule(opts.schedule).raw;
      if (opts.url) data.endpoint = validateOptionalUrl(opts.url);
      if (opts.header) {
        const headers = parseHeaders(opts.header);
        if (headers) data.httpHeaders = headers;
      }
      if (opts.method) data.httpMethod = opts.method;
      const enabled = parseEnabledFlag(opts.enabled);
      if (enabled !== undefined) data.enabled = enabled;
      try {
        await sdk.cron.update(projectId, jobId, data);
        console.log(`✓ Updated cron job ${jobId}`);
        if (opts.header?.length) console.log(`  ${opts.header.length} header(s) set for each fire`);
      } catch (e) { die(`Update failed: ${(e as Error).message}`); }
    });

  cronCmd
    .command('delete <jobId>')
    .description('Delete a cron job')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (jobId: string, opts: { project?: string; yes?: boolean }) => {
      const projectId = opts.project ?? die('No project ID (--project)');
      if (!opts.yes && !(await confirm(`Delete cron job ${jobId}? [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      const sdk = await loadSdk(ctx);
      try {
        await sdk.cron.delete(projectId, jobId);
        console.log(`✓ Deleted cron job ${jobId}`);
      } catch (e) { die(`Delete failed: ${(e as Error).message}`); }
    });

  cronCmd
    .command('trigger <jobId>')
    .description('Trigger a cron job immediately')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (jobId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        await sdk.cron.trigger(projectId, jobId);
        console.log(`✓ Job triggered`);
      } catch (e) { die(`Trigger failed: ${(e as Error).message}`); }
    });

  program.addCommand(cronCmd);
}