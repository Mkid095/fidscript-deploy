/**
 * CLI email — mailbox + alias lifecycle (the "set up email" verbs).
 * Add `mailbox create|list|delete` and `alias create|list|delete` to the
 * `email` group. Mirrors sdk.email.{createMailbox,listMailboxes,deleteMailbox,
 * listAliases,createAlias,deleteAlias}.
 */
import { Command } from 'commander';
import { CliContext, die, loadSdk, printTable } from './email-helpers';
import { confirmDelete } from './domains-helpers';

export function addEmailMailboxCommands(emailCmd: Command, ctx: CliContext, output: string): void {
  const cfg = ctx.loadConfig();
  const proj = '-p, --project <id>';

  const mailbox = emailCmd.command('mailbox');
  mailbox
    .command('list')
    .description('List mailboxes')
    .option(proj, 'Project ID')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const ms = (await sdk.email.listMailboxes(projectId)) as unknown as Array<Record<string, unknown>>;
        const rows = ms.map((m) => ({
          mailbox: m.email ? String(m.email) : `${String(m.localPart ?? '')}@${String(m.domain ?? '')}`,
          id: String(m.id ?? '').slice(0, 12),
          status: String(m.status ?? m.state ?? '—'),
          quota: m.quotaMb ? `${String(m.quotaMb)} MB` : '—',
        }));
        await printTable(rows, opts.output ?? output);
      } catch (e) {
        die(`List mailboxes failed: ${(e as Error).message}`);
      }
    });

  mailbox
    .command('create <localPart>')
    .description('Create a mailbox (e.g. "info" → info@<domain>)')
    .option('--domain <domain>', 'Domain the mailbox is on')
    .option('--password <pw>', 'Password (shown once; the platform stores it hashed)')
    .option('--name <displayName>', 'Display name')
    .option('--quota <mb>', 'Quota in MB')
    .option(proj, 'Project ID')
    .action(
      async (localPart: string, opts: { domain?: string; password?: string; name?: string; quota?: string; project?: string }) => {
        const domain = opts.domain ?? die('No domain (--domain)');
        const password = opts.password ?? die('No password (--password)');
        const sdk = await loadSdk(ctx);
        const projectId = opts.project ?? die('No project ID (--project)');
        try {
          const m = (await sdk.email.createMailbox(projectId, {
            domain,
            localPart,
            password,
            name: opts.name,
            quotaMb: opts.quota ? parseInt(opts.quota, 10) : undefined,
          })) as unknown as Record<string, unknown>;
          console.log(`✓ Created mailbox ${localPart}@${domain}`);
          if (m.id) console.log(`  id: ${String(m.id)}`);
        } catch (e) {
          die(`Create mailbox failed: ${(e as Error).message}`);
        }
      },
    );

  mailbox
    .command('delete <mailboxId>')
    .description('Delete a mailbox')
    .option(proj, 'Project ID')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (mailboxId: string, opts: { project?: string; yes?: boolean }) => {
      if (!opts.yes && !(await confirmDelete(`Delete mailbox ${mailboxId}? This is irreversible. [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        await sdk.email.deleteMailbox(projectId, mailboxId);
        console.log(`✓ Deleted mailbox ${mailboxId}`);
      } catch (e) {
        die(`Delete mailbox failed: ${(e as Error).message}`);
      }
    });

  const alias = emailCmd.command('alias');
  alias
    .command('list')
    .description('List mail aliases')
    .option(proj, 'Project ID')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const as = (await sdk.email.listAliases(projectId)) as unknown as Array<Record<string, unknown>>;
        const rows = as.map((a) => ({
          alias: a.localPart ? `${String(a.localPart)}@${String(a.domain ?? '')}` : String(a.id ?? ''),
          targets: a.targets ? String(a.targets).slice(0, 40) : '—',
          id: String(a.id ?? '').slice(0, 12),
        }));
        await printTable(rows, opts.output ?? output);
      } catch (e) {
        die(`List aliases failed: ${(e as Error).message}`);
      }
    });

  alias
    .command('create <localPart>')
    .description('Create an alias that forwards to a mailbox / external / webhook')
    .option('--domain <domain>', 'Domain the alias is on')
    .option('--to-mailbox <mailboxId>', 'Forward to a platform mailbox')
    .option('--to <address>', 'Forward to an external address')
    .option('--webhook <url>', 'Forward to a webhook')
    .option(proj, 'Project ID')
    .action(
      async (
        localPart: string,
        opts: { domain?: string; toMailbox?: string; to?: string; webhook?: string; project?: string },
      ) => {
        const domain = opts.domain ?? die('No domain (--domain)');
        const targets: Array<{ type: 'mailbox' | 'external' | 'webhook'; mailboxId?: string; address?: string; url?: string }> = [];
        if (opts.toMailbox) targets.push({ type: 'mailbox', mailboxId: opts.toMailbox });
        if (opts.to) targets.push({ type: 'external', address: opts.to });
        if (opts.webhook) targets.push({ type: 'webhook', url: opts.webhook });
        if (!targets.length) die('Give at least one target (--to-mailbox / --to / --webhook)');
        const sdk = await loadSdk(ctx);
        const projectId = opts.project ?? die('No project ID (--project)');
        try {
          await sdk.email.createAlias(projectId, { domain, localPart, targets });
          console.log(`✓ Created alias ${localPart}@${domain} → ${targets.map((t) => t.type).join(', ')}`);
        } catch (e) {
          die(`Create alias failed: ${(e as Error).message}`);
        }
      },
    );

  alias
    .command('delete <aliasId>')
    .description('Delete an alias')
    .option(proj, 'Project ID')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (aliasId: string, opts: { project?: string; yes?: boolean }) => {
      if (!opts.yes && !(await confirmDelete(`Delete alias ${aliasId}? [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        await sdk.email.deleteAlias(projectId, aliasId);
        console.log(`✓ Deleted alias ${aliasId}`);
      } catch (e) {
        die(`Delete alias failed: ${(e as Error).message}`);
      }
    });

  void cfg;
}
