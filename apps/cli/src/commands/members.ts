/**
 * CLI commands — project membership (C2).
 * `members list` — who can touch the project
 * `members add <email> [--role r]` — invite-free add: the account is
 *   created on first sign-in if it does not exist yet (server-side
 *   lookup-or-create), so a teammate gets a link that already works
 * `members remove <email-or-userId>` — drop a member (owner-only)
 *
 * These are the fix for the "membership gap" class of errors: a device
 * credential resolving to a non-member account is now closable from the
 * terminal — add the account, or remove the stale one.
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

interface MemberRow {
  id?: string;
  userId?: string;
  email?: string;
  role?: string;
}

export function registerMembersCommands(program: Command, ctx: CliContext): void {
  const members = new Command('members');
  const cfg = ctx.loadConfig();
  const output = (program.opts().output as string) ?? cfg.outputFormat ?? 'table';

  members
    .command('list')
    .description('List a project\'s members (who can run its CLI operations)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res = (await sdk.projects.listMembers(projectId)) as
          | MemberRow[]
          | { members?: MemberRow[] };
        const rows: MemberRow[] = Array.isArray(res) ? res : (res.members ?? []);
        for (const m of rows) {
          console.log(`${m.role ?? 'member'}\t${m.email ?? m.userId ?? m.id ?? ''}`);
        }
        if (!rows.length) console.log('(no members recorded — the project owner acts alone)');
      } catch (e) {
        die(`List failed: ${(e as Error).message}`);
      }
    });

  members
    .command('add <email>')
    .description('Add (or create) a member by email; default role: admin')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-r, --role <role>', 'Role: admin | developer | viewer', 'admin')
    .action(async (email: string, opts: { project?: string; role?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        await sdk.projects.addMember(projectId, email, opts.role ?? 'admin');
        console.log(`✓ ${email} added to ${projectId.slice(0, 8)}… as ${opts.role ?? 'admin'}`);
        console.log('Their next sign-in already carries the membership.');
      } catch (e) {
        die(`Add failed: ${(e as Error).message}`);
      }
    });

  members
    .command('remove <who>')
    .description('Remove a member: an email (looked up in the list) or a userId')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (who: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        let target = who;
        if (!/^[0-9a-f-]{36}$/i.test(who)) {
          // An email: resolve it against the current member list first.
          const res = (await sdk.projects.listMembers(projectId)) as
            | MemberRow[]
            | { members?: MemberRow[] };
          const rows: MemberRow[] = Array.isArray(res) ? res : (res.members ?? []);
          const hit = rows.find((m) => (m.email ?? '').toLowerCase() === who.toLowerCase());
          if (!hit?.userId) {
            die(`No member ${who} on this project — 'members list' shows who is on it`);
          }
          target = hit.userId;
        }
        await sdk.projects.removeMember(projectId, target);
        console.log(`✓ ${who} removed from ${projectId.slice(0, 8)}…`);
      } catch (e) {
        die(`Remove failed: ${(e as Error).message}`);
      }
    });

  program.addCommand(members);
}
