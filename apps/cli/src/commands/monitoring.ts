/**
 * CLI commands — monitoring (metrics, alerts, notification channels).
 * Mirrors sdk.monitoring.*; follows the patterns in deployments.ts.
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
  if (!ctx.apiUrl) die('No API URL configured — set FIDScript_API_URL env var or run: fidscript configure');
  const apiKey = ctx.getApiKey() ?? die('Not logged in');
  const { createFidscript } = require('@fidscript-deploy/sdk');
  return createFidscript({ apiKey, baseURL: ctx.apiUrl });
}

export function registerMonitoringCommands(program: Command, ctx: CliContext): void {
  const mon = new Command('monitoring');
  mon.description('The project’s metrics, alerts, and notification channels');
  const cfg = ctx.loadConfig();
  const project = (opts: { project?: string }): string =>
    opts.project ?? die('No project ID (--project or set currentProject)');

  mon.command('metrics <metricName>')
    .description('Read a metric’s recent points')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-n, --limit <n>', 'How many points', '100')
    .action(async (metricName: string, opts: { project?: string; limit: string }) => {
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await sdk.monitoring.getMetrics(project(opts), metricName, Number(opts.limit) || 100);
        console.log(JSON.stringify(res, null, 2));
      } catch (e) { die(`Metrics read failed: ${(e as Error).message}`); }
    });

  const alerts = mon.command('alerts').description('Alerts and their rules');
  alerts.command('list')
    .description('The alerts, optionally filtered by status')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--status <status>', 'firing | resolved | acknowledged', '')
    .action(async (opts: { project?: string; status?: string }) => {
      const sdk = await loadSdk(ctx);
      const res: any = await sdk.monitoring.getAlerts(project(opts), opts.status || undefined).catch((e: unknown) => die(short(e)));
      console.log(JSON.stringify(res, null, 2));
    });
  alerts.command('acknowledge <alertId>')
    .description('Acknowledge an alert')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (alertId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      try {
        const a: any = await sdk.monitoring.acknowledgeAlert(project(opts), alertId);
        console.log(`Acknowledged alert ${alertId} — ${a.status}`);
      } catch (e) { die(`Acknowledge failed: ${(e as Error).message}`); }
    });
  alerts.command('resolve <alertId>')
    .description('Resolve an alert')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (alertId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      try {
        const a: any = await sdk.monitoring.resolveAlert(project(opts), alertId);
        console.log(`Resolved alert ${alertId} — ${a.status}`);
      } catch (e) { die(`Resolve failed: ${(e as Error).message}`); }
    });

  const rules = mon.command('rules').description('The alert rules');
  rules.command('list')
    .description('The alert rules')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await sdk.monitoring.listAlertRules(project(opts));
        console.log(JSON.stringify(res, null, 2));
      } catch (e) { die(`Rules read failed: ${(e as Error).message}`); }
    });

  const channels = mon.command('channels').description('Notification channels');
  channels.command('list')
    .description('The notification channels')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await sdk.monitoring.listNotificationChannels(project(opts));
        console.log(JSON.stringify(res, null, 2));
      } catch (e) { die(`Channels read failed: ${(e as Error).message}`); }
    });
  channels.command('test <channelId>')
    .description('Send a test notification through a channel')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (channelId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await sdk.monitoring.testNotificationChannel(project(opts), channelId);
        console.log(JSON.stringify(res, null, 2));
      } catch (e) { die(`Channel test failed: ${(e as Error).message}`); }
    });

  program.addCommand(mon);
}

function short(e: unknown): string {
  return (e as { message?: string })?.message ?? String(e);
}
