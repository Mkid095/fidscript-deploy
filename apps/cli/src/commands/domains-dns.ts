/**
 * CLI domains — DNS apply ("set up the DNS" verbs).
 * Add a `domains dns` subgroup: show what records a domain needs (plan),
 * push them to the provider in one shot (auto-configure), or drive the
 * manual change-set flow (create/apply/rollback/propagation). Mirrors
 * sdk.domains.{getDnsRecords, listChangeSets, applyChangeSet,
 * rollbackChangeSet, checkPropagation} + the API's auto-configure route
 * (reached via the raw client — it is not in the SDK's typed modules yet).
 */
import { Command } from 'commander';
import { CliContext, die, loadSdk, printTable, confirmDelete } from './domains-helpers';
import { rawClient } from './cli-runtime-helpers';

export function addDomainsDnsCommands(domainsCmd: Command, ctx: CliContext, output: string): void {
  const dns = domainsCmd.command('dns');
  const proj = '-p, --project <id>';

  dns
    .command('plan <domainId>')
    .description('Show the DNS records this domain needs (to add at your provider)')
    .option(proj, 'Project ID')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (domainId: string, opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const res = (await sdk.domains.getDnsRecords(projectId, domainId)) as unknown as {
          records?: Array<Record<string, unknown>>;
        };
        const rows = (res.records ?? []).map((r) => ({
          name: String(r.name ?? ''),
          type: String(r.type ?? ''),
          value: String(r.value ?? '').slice(0, 50),
          ttl: r.ttl ? String(r.ttl) : '—',
        }));
        await printTable(rows, opts.output ?? output);
      } catch (e) {
        die(`DNS plan failed: ${(e as Error).message}`);
      }
    });

  dns
    .command('auto-configure <domainId>')
    .description('One-shot: publish the required DNS records to the connected provider')
    .option(proj, 'Project ID')
    .action(async (domainId: string, opts: { project?: string }) => {
      const client = await rawClient(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const res = (await client.post(
          `/api/v1/projects/${projectId}/domains/${domainId}/dns-records/auto-configure`,
        )) as unknown as Record<string, unknown>;
        console.log(`✓ Auto-configured DNS for ${domainId}`);
        if (Object.keys(res).length) console.log(JSON.stringify(res, null, 2).slice(0, 500));
      } catch (e) {
        die(`Auto-configure failed: ${(e as Error).message}`);
      }
    });

  dns
    .command('list <domainId>')
    .description('List DNS change-sets for a domain')
    .option(proj, 'Project ID')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (domainId: string, opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const res = (await sdk.domains.listChangeSets(projectId, domainId)) as unknown as
          | Array<Record<string, unknown>>
          | { changeSets?: Array<Record<string, unknown>> };
        const cs = Array.isArray(res) ? res : res.changeSets ?? [];
        const rows = cs.map((c) => ({
          id: String(c.id ?? '').slice(0, 16),
          status: String(c.status ?? '—'),
          ops: c.operations ? String(c.operations) : '—',
          created: c.createdAt ? new Date(String(c.createdAt)).toLocaleDateString() : '—',
        }));
        await printTable(rows, opts.output ?? output);
      } catch (e) {
        die(`List change-sets failed: ${(e as Error).message}`);
      }
    });

  dns
    .command('apply <changeSetId>')
    .description('Apply a change-set (push its records to the provider)')
    .option(proj, 'Project ID')
    .action(async (changeSetId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const res = (await sdk.domains.applyChangeSet(projectId, changeSetId)) as unknown as Record<string, unknown>;
        console.log(`✓ Applied change-set ${changeSetId}`);
        if (Object.keys(res ?? {}).length) console.log(JSON.stringify(res, null, 2).slice(0, 400));
      } catch (e) {
        die(`Apply failed: ${(e as Error).message}`);
      }
    });

  dns
    .command('rollback <changeSetId>')
    .description('Roll back a change-set')
    .option(proj, 'Project ID')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (changeSetId: string, opts: { project?: string; yes?: boolean }) => {
      if (!opts.yes && !(await confirmDelete(`Roll back change-set ${changeSetId}? [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        await sdk.domains.rollbackChangeSet(projectId, changeSetId);
        console.log(`✓ Rolled back change-set ${changeSetId}`);
      } catch (e) {
        die(`Rollback failed: ${(e as Error).message}`);
      }
    });

  dns
    .command('propagation <domainId>')
    .description('Check whether the DNS has propagated')
    .option(proj, 'Project ID')
    .action(async (domainId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const res = (await sdk.domains.checkPropagation(projectId, domainId)) as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(res ?? {})) console.log(`${k.padEnd(14)} ${String(v)}`);
      } catch (e) {
        die(`Propagation check failed: ${(e as Error).message}`);
      }
    });
}
