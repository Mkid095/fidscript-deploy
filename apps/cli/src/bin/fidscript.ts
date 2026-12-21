#!/usr/bin/env node
/**
 * Phase 18 — FIDScript CLI entry point.
 * Usage: fidscript <command> [options]
 *
 * This is the thin entry point. It:
 *   1. Parses argv and prints help/version.
 *   2. Stores API key on `login` / clears on `logout`.
 *   3. Prints the current user on `whoami`.
 *   4. Dispatches every other command to its register*Commands() module
 *      under ../commands. See each module's file header for the SDK method
 *      it wraps. No hardcoded default API URL — every open-source consumer
 *      picks their own host via FIDScript_API_URL or ~/.fidscript/config.json.
 */
import { Command } from 'commander';
import { writeFileSync, chmodSync, existsSync, readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const CLI_VERSION = (() => {
  // Try to read version from package.json adjacent to this file
  // (works in both dev via ts-node and after pnpm build)
  try {
    const pkgPath = resolve(__dirname, '../../package.json');
    const content = existsSync(pkgPath)
      ? JSON.parse(readFileSync(pkgPath, 'utf8'))
      : { version: '1.1.1' };
    return content.version ?? '1.1.1';
  } catch {
    return '1.1.1';
  }
})();
import {
  ensureDir,
  CREDENTIALS_FILE,
  loadConfig,
  loadCredentials,
  resolveApiKey,
} from '../config/index';
import { die, loadSdk } from '../commands/cli-runtime-helpers';
import { addLoginCommand } from '../commands/login';
import { addConfigureCommand } from '../commands/configure';
import { addGuideCommand } from '../commands/guide';
import { apiUrlFor } from '../url';
import { registerWhatsappCommands } from '../commands/whatsapp';
import { registerSkillCommands } from '../commands/skill';
import { registerRegistryAccountCommands } from '../commands/registry-account';
import { registerRegistryProjectCommands } from '../commands/registry-project';
import { registerFunctionsCommands } from '../commands/functions';
import { registerDatabasesCommands } from '../commands/databases';
import { registerInstantCommands } from '../commands/instant';
import { registerRegistryCommands } from '../commands/registry';
import { registerCronCommands } from '../commands/cron';
import { registerDomainsCommands } from '../commands/domains';
import { registerStorageCommands } from '../commands/storage';
import { registerQueuesCommands } from '../commands/queues';
import { registerEnvCommands } from '../commands/env';
import { registerMembersCommands } from '../commands/members';
import { registerProjectsCommands } from '../commands/projects';
import { registerDeploymentsCommands } from '../commands/deployments';
import { registerGithubCommands } from '../commands/github';
import { registerObservabilityCommands } from '../commands/observability';
import { registerMonitoringCommands } from '../commands/monitoring';
import { registerApplicationsCommands } from '../commands/applications';
import { registerEmailCommands } from '../commands/email';
import { addInitCommand } from '../commands/init';
import { addLogsCommand } from '../commands/logs';
import { addUpdateCommand } from '../commands/update';
import { registerDoctorCommands } from '../commands/doctor';
import { registerKeysCommands } from '../commands/keys';
import { registerSystemCommands } from '../commands/system';

function getApiKey(): string | undefined {
  return resolveApiKey(loadCredentials());
}

async function run(argv: string[]): Promise<void> {
  const cfg = loadConfig();
  const program = new Command();
  program
    .name('fidscript')
    .version(CLI_VERSION)
    .option('-o, --output <fmt>', 'Output format: table|json|raw', cfg.outputFormat ?? 'table')
    .addHelpText(
      'after',
      '\nQuick start: fidscript configure → fidscript login → fidscript projects list\n' +
        'Full guide: fidscript guide\n',
    );

  // login: `fidscript login` signs in with email + password;
  // `fidscript login <key>` stores a token the dashboard made.
  addLoginCommand(program, { apiUrl: cfg.apiUrl });

  // logout — the device face of login, run in reverse: the keys this CLI
  // minted (the ones that remember their id) are revoked server-side while
  // they still can, and then everything local is cleared. A raw key pasted
  // by hand has no id; its revocation stays a dashboard act, and the
  // message says so.
  program
    .command('logout')
    .description('Revoke this device\'s keys on the platform, then remove stored credentials')
    .action(async () => {
      const creds = loadCredentials();
      const keyIds = creds.keyIds ?? {};
      const names = Object.keys(creds.keys ?? {});
      const revocable = names.filter((name) => keyIds[name]);
      const kept = names.filter((name) => !keyIds[name]);
      // The address, resolved not read raw: env → saved config → registry
      // the install was routed to. A bare domain in config.json would be
      // an "Invalid URL" at request time; the resolver normalizes it.
      const apiUrl = apiUrlFor();

      if (revocable.length > 0) {
        const { FidscriptClient } = await import('@fidscript-deploy/sdk');
        for (const name of revocable) {
          const client = new FidscriptClient({
            apiKey: creds.keys![name],
            baseURL: apiUrl,
          });
          const result = await client
            .delete<{ success: boolean }>(`/api/v1/auth/api-keys/${keyIds[name]}`)
            .catch((e) => ({ success: false, error: (e as Error).message }));
          if (result.success) {
            console.log(`  ✓ revoked ${name} on the platform`);
          } else {
            console.log(
              `  · ${name}: could not revoke (${String((result as { error?: string }).error ?? 'unknown')}) — it is cleared locally only; revoke it in the dashboard if it was a real key.`,
            );
          }
        }
      }
      if (kept.length > 0) {
        console.log(
          `  · ${kept.join(', ')}: cleared locally only — a key minted elsewhere is revoked from the dashboard's keys list.`,
        );
      }
      ensureDir();
      writeFileSync(CREDENTIALS_FILE, JSON.stringify({}), 'utf8');
      chmodSync(CREDENTIALS_FILE, 0o600);
      console.log('Logged out.');
    });

  // whoami — the identity block, from the platform: who the key acts as,
  // what it reaches, and where the CLI is pointed. Nothing here is a
  // local guess.
  program.command('whoami').description('Show current identity and project memberships').action(async () => {
    const cfgInner = loadConfig();
    const ctx = { apiUrl: cfgInner.apiUrl, getApiKey, loadConfig };
    const apiKey = ctx.getApiKey();
    if (apiKey) {
      // The address is resolved, not read raw: env → saved config → the
      // registry the install was routed to. A bare domain in config.json
      // would otherwise be an "Invalid URL" at request time.
      const api = apiUrlFor();
      const { FidscriptClient } = await import('@fidscript-deploy/sdk');
      const client = new FidscriptClient({ apiKey, baseURL: api });
      try {
        const me = await client.get<{ user?: { name?: string; email?: string; role?: string } }>(
          '/api/v1/auth/me',
        );
        const user = me.user ?? (me as unknown as { name?: string; email?: string; role?: string });
        console.log('FIDScript Account');
        console.log('');
        if (user.name) console.log(`  User:     ${user.name}`);
        if (user.email) console.log(`  Email:    ${user.email}`);
        if (user.role) console.log(`  Role:     ${user.role}`);
        console.log(`  Status:   Authenticated (API key)`);
        console.log(`  API:      ${api}`);
        const res = (await client.get<{ projects?: Array<{ name: string; role?: string; id: string }> }>(
          '/api/v1/projects',
        ).catch(() => ({ projects: [] }))) as {
          projects?: Array<{ name: string; role?: string; id: string }>;
        };
        const projects = res.projects ?? [];
        if (projects.length > 0) {
          console.log(`  Workspaces (${projects.length}):`);
          for (const p of projects) {
            console.log(`    - ${p.name} (${p.role ?? 'member'})`);
          }
        } else {
          console.log('  No project memberships found.');
        }
      } catch (e) {
        die(`Authentication failed: ${(e as Error).message}`);
      }
    } else {
      const sdk = await loadSdk(ctx);
      try {
        const user = await sdk.auth.me();
        console.log(`Logged in as ${user.email} (role: ${user.role})`);
      } catch (e) {
        die(`Authentication failed: ${(e as Error).message}`);
      }
    }
  });

  const ctx = { apiUrl: cfg.apiUrl, getApiKey, loadConfig };

  // Top-level single commands (extracted to keep entry under 150L)
  addInitCommand(program, ctx);
  addLogsCommand(program, ctx);
  addUpdateCommand(program);

  // The operator story: configure where, log in once, and read the guide.
  addConfigureCommand(program, { apiUrl: cfg.apiUrl });
  addGuideCommand(program);
  registerSkillCommands(program);

  // ── COMMAND MODULES (register their own subcommands) ───────────────────
  registerFunctionsCommands(program, ctx);
  registerDatabasesCommands(program, ctx);
  registerCronCommands(program, ctx);
  registerDomainsCommands(program, ctx);
  registerStorageCommands(program, ctx);
  registerQueuesCommands(program, ctx);
  registerEnvCommands(program, ctx);
  registerProjectsCommands(program, ctx);
  registerDeploymentsCommands(program, ctx);
  registerGithubCommands(program, ctx);
  registerObservabilityCommands(program, ctx);
  registerMonitoringCommands(program, ctx);
  registerDoctorCommands(program);
  registerApplicationsCommands(program, ctx);
  registerEmailCommands(program, ctx);
  registerKeysCommands(program, ctx);
  registerSystemCommands(program, ctx);
  registerInstantCommands(program, ctx);
  registerWhatsappCommands(program, ctx);
  registerRegistryCommands(program, ctx);

  // The registry's own account, tied to the platform user: link / unlink / status.
  const registryCmd = program.commands.find((c) => c.name() === 'registry');
  if (registryCmd) {
    registerRegistryAccountCommands(registryCmd, ctx);
    // The registry at project level: the project's account, its package
    // choices, and the read that keeps them honest.
    registerRegistryProjectCommands(registryCmd, ctx);
  }

  await program.parseAsync(argv);
}

run(process.argv).catch(e => { console.error(e); process.exit(1); });