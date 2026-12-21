/**
 * CLI email — webhook subcommands (create / list / update / test / delete).
 * Points a project's email-lifecycle events (bounced, complained, delivered,
 * …) at a URL — typically a public function — so a scripted setup can wire
 * the bounce/receipt pipeline without the dashboard. Mirrors sdk.email.*Webhook.
 */
import { Command } from 'commander';
import { CliContext, die, loadSdk, printTable } from './email-helpers';
import { confirm } from './cron-helpers';

export type { CliContext };

/** The event names the email dispatch accepts. */
const WEBHOOK_EVENTS = ['sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'failed'] as const;
type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Split a comma-separated event list and validate it against the known set. */
function parseEvents(raw: string | undefined): WebhookEvent[] | undefined {
  if (!raw) return undefined;
  const events = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = events.filter((e) => !(WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (bad.length) {
    die(`Unknown event(s): ${bad.join(', ')}. Use one of: ${WEBHOOK_EVENTS.join(', ')}.`);
  }
  return events as WebhookEvent[];
}

interface WebhookOptions {
  project?: string;
  url?: string;
  events?: string;
  active?: string;
  yes?: boolean;
}

export function addEmailWebhookCommands(emailCmd: Command, ctx: CliContext, output: string): void {
  const webhook = new Command('webhook').description('Email delivery-event webhooks');

  webhook
    .command('create')
    .description('Register an email webhook (point bounces/receipts at a URL)')
    .option('-p, --project <id>', 'Project ID')
    .option('--url <url>', 'The HTTP(S) endpoint to POST events to')
    .option('--events <e1,e2,...>', `Comma-separated events (${WEBHOOK_EVENTS.join(',')})`)
    .action(async (opts: WebhookOptions) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const url = opts.url ?? die('A --url is required');
      const events = parseEvents(opts.events) ?? die('At least one --events value is required');
      try {
        const sub = await sdk.email.createWebhook(projectId, { url, events });
        console.log(`✓ Webhook ${sub.id} -> ${url}`);
        console.log(`  events: ${(sub.events as string[]).join(', ')}`);
        console.log(`  secret: ${sub.secret}`);
      } catch (e) { die(`Create failed: ${(e as Error).message}`); }
    });

  webhook
    .command('list')
    .description('List the project\'s email webhooks')
    .option('-p, --project <id>', 'Project ID')
    .action(async (opts: WebhookOptions) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const rows = ((await sdk.email.listWebhooks(projectId)) as unknown as Array<Record<string, unknown>>).map((w) => ({
          id: typeof w.id === 'string' ? w.id.slice(0, 12) : '',
          url: String(w.url ?? ''),
          events: Array.isArray(w.events) ? (w.events as string[]).join(',') : '',
          active: w.isActive ? '✓' : '✗',
          ok: Number(w.successCount ?? 0),
          fail: Number(w.failureCount ?? 0),
        }));
        await printTable(rows, output);
      } catch (e) { die(`List failed: ${(e as Error).message}`); }
    });

  webhook
    .command('update <id>')
    .description('Update an email webhook')
    .option('-p, --project <id>', 'Project ID')
    .option('--url <url>', 'New endpoint')
    .option('--events <e1,e2,...>', `New event set (${WEBHOOK_EVENTS.join(',')})`)
    .option('--active <true|false>', 'Enable / disable delivery')
    .action(async (id: string, opts: WebhookOptions) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const data: Partial<{ url: string; events: string[]; isActive: boolean }> = {};
      if (opts.url) data.url = opts.url;
      const events = parseEvents(opts.events);
      if (events) data.events = events;
      if (opts.active !== undefined) data.isActive = opts.active === 'true';
      if (!data.url && !data.events && data.isActive === undefined) die('Nothing to update (--url, --events, or --active)');
      try {
        await sdk.email.updateWebhook(projectId, id, data);
        console.log(`✓ Updated webhook ${id}`);
      } catch (e) { die(`Update failed: ${(e as Error).message}`); }
    });

  webhook
    .command('test <id>')
    .description('Send a test event to the webhook URL')
    .option('-p, --project <id>', 'Project ID')
    .action(async (id: string, opts: WebhookOptions) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const res = await sdk.email.testWebhook(projectId, id);
        const detail = res.delivered
          ? `✓ Test event delivered${res.statusCode ? ` (HTTP ${res.statusCode})` : ''} after ${res.attempts} attempt(s)`
          : `✗ Test event NOT delivered${res.statusCode ? ` (HTTP ${res.statusCode})` : ''} after ${res.attempts} attempt(s)`;
        console.log(detail);
        if (!res.delivered) process.exitCode = 1;
      } catch (e) { die(`Test failed: ${(e as Error).message}`); }
    });

  webhook
    .command('delete <id>')
    .description('Delete an email webhook')
    .option('-p, --project <id>', 'Project ID')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (id: string, opts: WebhookOptions) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      if (!opts.yes && !(await confirm(`Delete webhook ${id}? [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      try {
        await sdk.email.deleteWebhook(projectId, id);
        console.log(`✓ Deleted webhook ${id}`);
      } catch (e) { die(`Delete failed: ${(e as Error).message}`); }
    });

  emailCmd.addCommand(webhook);
}
