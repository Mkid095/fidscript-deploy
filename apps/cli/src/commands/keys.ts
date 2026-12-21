/**
 * CLI commands — keys (project API keys: fsk_/fpk_).
 *
 * The "make the project work" step: mint a project key so an app or agent can
 * talk to the platform on the project's behalf, list the keys, revoke one.
 * Mirrors sdk.projects.{listApiKeys,createApiKey,revokeApiKey}. The plaintext
 * value is shown exactly once at create — the platform keeps only the
 * encrypted form.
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

export function registerKeysCommands(program: Command, ctx: CliContext): void {
  const keys = new Command('keys');
  const cfg = ctx.loadConfig();
  const output = (o?: { output?: string }) =>
    o?.output ?? ((program.opts().output as string | undefined) ?? cfg.outputFormat ?? 'table');

  keys
    .command('scopes')
    .description('Every scope a key may be granted, grouped, with what each reaches')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (opts: { output?: string }) => {
      const client = await rawClient(ctx);
      try {
        const res = (await client.get('/api/v1/auth/scope-catalogue')) as unknown as {
          scopes?: string[];
          catalog?: Array<{ scope: string; group: string; description: string }>;
        };
        const catalog = res.catalog;
        if (opts.output === 'json') {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        if (!catalog || catalog.length === 0) {
          // Older platform: only the bare allowlist. Fall back to it, no descriptions.
          const rows = (res.scopes ?? []).map((s) => ({ scope: s, group: '—', description: '' }));
          await printTable(rows, output(opts));
          return;
        }
        const rows = catalog.map((e) => ({
          scope: e.scope,
          group: e.group,
          description: e.description,
        }));
        await printTable(rows, output(opts));
      } catch (e) {
        die(`List scopes failed: ${(e as Error).message}`);
      }
    });

  keys
    .command('list')
    .description('List a project API keys (id, name, created)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const ks = (await sdk.projects.listApiKeys(projectId)) as Array<Record<string, unknown>>;
        const rows = ks.map((k) => ({
          id: String(k.id ?? '').slice(0, 16),
          name: String(k.name ?? ''),
          created: k.createdAt ? new Date(String(k.createdAt)).toLocaleDateString() : '—',
        }));
        await printTable(rows, output(opts));
      } catch (e) {
        die(`List failed: ${(e as Error).message}`);
      }
    });

  keys
    .command('create <name>')
    .description('Mint a project API key (plaintext shown once)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--perm <scope>', 'Scope to grant (repeatable; omit = unrestricted). See fidscript keys scopes', (v, c: string[]) => c.concat([v]), [])
    .action(async (name: string, opts: { project?: string; perm?: string[] }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const perms = opts.perm?.length ? opts.perm : undefined;
      try {
        const res = (await sdk.projects.createApiKey(projectId, name, perms)) as unknown as {
          key?: string;
          apiKey?: { id?: string };
        };
        console.log(`✓ Created key "${name}"${perms ? ` (granted: ${perms.join(', ')})` : ' (unrestricted within the project)'}`);
        if (res.key) {
          console.log(`  value (shown once — store it now): ${res.key}`);
          console.log('  The platform keeps only the encrypted form; it is never returned again.');
        }
        if (res.apiKey?.id) console.log(`  id: ${res.apiKey.id}`);
      } catch (e) {
        die(`Create failed: ${(e as Error).message}`);
      }
    });

  keys
    .command('revoke <keyId>')
    .description('Revoke a project API key')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (keyId: string, opts: { project?: string; yes?: boolean }) => {
      if (!opts.yes && !(await confirmDelete(`Revoke key ${keyId}? [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        await sdk.projects.revokeApiKey(projectId, keyId);
        console.log(`✓ Revoked key ${keyId}`);
      } catch (e) {
        die(`Revoke failed: ${(e as Error).message}`);
      }
    });

  program.addCommand(keys);
}
