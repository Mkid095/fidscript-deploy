/**
 * CLI email keys (C4) — the ek_ send keys that back a project's REST
 * email path (and the functions' in-process bridge). The dashboard's
 * key panel as a CLI:
 *
 *   fidscript email key create <name> [-p project]   (prints the key ONCE)
 *   fidscript email key list [-p project]
 *   fidscript email key revoke <keyId> [-p project]
 *   fidscript email key default [-p project]         (the install key, re-readable)
 *
 * `create`'s printed value is the only time the plaintext exists — the
 * platform stores its hash, exactly like every other key on this
 * platform.
 */
import { Command } from 'commander';
import { CliContext, die, loadSdk } from './email-helpers';

export function addEmailKeyCommands(email: Command, ctx: CliContext, output: string): void {
  const key = email.command('key').description('Email API keys (ek_) — mint / list / revoke the send key');

  key
    .command('create <name>')
    .description('Mint a new ek_ send key; the value is shown exactly once')
    .option('-p, --project <id>', 'Project ID', ctx.loadConfig().currentProject ?? '')
    .option('--scope <scope>', 'Repeatable scope (default email.send)', (v: string, prev: string[]) => [...prev, v], [] as string[])
    .action(async (name: string, opts: { project?: string; scope: string[] }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res = await (sdk as unknown as {
          email: {
            keys: {
              create: (pid: string, n: string, o?: { scopes?: string[] }) => Promise<{ key: string; id: string; scopes?: string[] }>;
            };
          };
        }).email.keys.create(projectId, name, opts.scope.length ? { scopes: opts.scope } : undefined);
        console.log(`✓ Created email key "${name}" (${projectId.slice(0, 8)}…)`);
        console.log(`  key: ${res.key}`);
        console.log('Store it now — the platform keeps only its hash.');
      } catch (e) {
        die(`Key create failed: ${(e as Error).message}`);
      }
    });

  key
    .command('list')
    .description('List the project\'s email keys (identities, never the values)')
    .option('-p, --project <id>', 'Project ID', ctx.loadConfig().currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const keys = await (sdk as unknown as {
          email: { keys: { list: (pid: string) => Promise<Record<string, unknown>[]> }; };
        }).email.keys.list(projectId);
        if (!keys.length) {
          console.log('(no email keys — create one: fidscript email key create <name>)');
          return;
        }
        for (const k of keys) {
          const row = k as Record<string, unknown>;
          console.log(
            `${String(row.id ?? '').slice(0, 8)}\t${row.name ?? ''}\t${Array.isArray(row.scopes) ? row.scopes.join(',') : ''}${row.isDefault ? '\t(default)' : ''}`,
          );
        }
        if (output === 'json') console.log(JSON.stringify(keys, null, 2));
      } catch (e) {
        die(`Key list failed: ${(e as Error).message}`);
      }
    });

  key
    .command('revoke <keyId>')
    .description('Revoke a key (its id from `email key list`) — it stops authenticating immediately')
    .option('-p, --project <id>', 'Project ID', ctx.loadConfig().currentProject ?? '')
    .action(async (keyId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        await (sdk as unknown as {
          email: { keys: { revoke: (pid: string, id: string) => Promise<unknown> }; };
        }).email.keys.revoke(projectId, keyId);
        console.log(`✓ Revoked email key ${keyId.slice(0, 8)}…`);
      } catch (e) {
        die(`Key revoke failed: ${(e as Error).message}`);
      }
    });

  key
    .command('default')
    .description('The platform-minted default send key (what install uses) — re-readable by design')
    .option('-p, --project <id>', 'Project ID', ctx.loadConfig().currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const d = await (sdk as unknown as {
          email: { keys: { getDefault: (pid: string) => Promise<{ key?: string } | null> }; };
        }).email.keys.getDefault(projectId);
        if (!d?.key) {
          console.log('(no default key yet — the project has not linked its domain; install mints it at link time)');
          return;
        }
        console.log(d.key);
      } catch (e) {
        die(`Key default failed: ${(e as Error).message}`);
      }
    });
}
