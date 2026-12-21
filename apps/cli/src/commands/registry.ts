/**
 * CLI commands — registry.
 *
 * The FIDScript npm registry (registry.fidscript.com), driven from the
 * terminal: who am I, what have I published, what is out there, and how do
 * I publish again.
 *
 * This is the CLI's own client of the registry. It does not go through the
 * MCP server — the registry speaks HTTP, and a person at a terminal should
 * not have to speak MCP to it.
 */
import { Command } from 'commander';
import { print } from '../utils/output';
import { registryUrl, readRegistryToken } from './registry-auth';
import {
  getPackument,
  listLocalPackages,
  listMyPackages,
  listVersions,
  whoami,
  type RegistryClient,
} from './registry-client';
import { registerRegistryWriteCommands } from './registry-write';
import { findGuide } from './registry-guide';

export interface RegistryCliContext {
  loadConfig(): { apiUrl?: string; outputFormat?: string; currentProject?: string };
}

function die(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

/** A client for the registry, or a clear reason why there is not one. */
export function registryClient(): RegistryClient {
  const token = readRegistryToken();
  if (!token) {
    die(
      'No registry token. Set FIDScript_REGISTRY_TOKEN, or run: fidscript registry login --token <your token>',
    );
  }
  return { registryUrl: registryUrl(), token };
}

/**
 * A client that reads without a token. The registry's public scopes allow
 * anonymous reads, so `browse` and `search` work without a login; publishing
 * still demands one.
 */
function anonymousClient(): RegistryClient {
  const token = readRegistryToken();
  return { registryUrl: registryUrl(), token: token };
}

export function registerRegistryCommands(program: Command, ctx: RegistryCliContext): void {
  const registry = new Command('registry');
  registry.description('Publish to and inspect the FIDScript npm registry');
  const format = (): 'table' | 'json' | 'raw' =>
    (ctx.loadConfig().outputFormat as 'table' | 'json' | 'raw') ?? 'table';

  registry.command('whoami')
    .description('Show which registry account the token belongs to')
    .action(async () => {
      try {
        const username = await whoami(registryClient());
        print({ registry: registryUrl(), username }, format());
      } catch (e) {
        die((e as Error).message);
      }
    });

  registry.command('list')
    .description('List the packages your account owns')
    .action(async () => {
      try {
        const packages = await listMyPackages(registryClient());
        print(packages.map((name) => ({ package: name })), format(), ['package']);
      } catch (e) {
        die((e as Error).message);
      }
    });

  registry.command('versions <package>')
    .description('List the published versions of a package')
    .action(async (name: string) => {
      try {
        const versions = await listVersions(registryClient(), name);
        print(versions.map((version) => ({ package: name, version })), format(), [
          'package',
          'version',
        ]);
      } catch (e) {
        die((e as Error).message);
      }
    });

  // The registry's own scopes — the packages that live in its store. The
  // public ones are readable without a login.
  const LOCAL_SCOPES = ['@fidscript-deploy', '@fidscript', '@viventure', '@nextmavens', '@soostori'];

  registry.command('browse')
    .description('Browse the packages the registry stores (its own scopes, anonymous read)')
    .option('--all', 'Include the private scopes (a token is needed for the ones that refuse)')
    .action(async (opts: { all?: boolean }) => {
      try {
        const client = opts.all ? registryClient() : anonymousClient();
        const packages = await listLocalPackages(client, LOCAL_SCOPES);
        print(packages, format(), ['name', 'latest', 'description']);
      } catch (e) {
        die((e as Error).message);
      }
    });

  registry.command('search <query>')
    .description('Search the registry’s own packages (not the npmjs proxy)')
    .option('--limit <n>', 'How many results to show', '20')
    .action(async (query: string, opts: { limit: string }) => {
      try {
        const client = anonymousClient();
        const all = await listLocalPackages(client, LOCAL_SCOPES);
        const needle = query.toLowerCase();
        const results = all
          .filter((p) => p.name.toLowerCase().includes(needle) || (p.description ?? '').toLowerCase().includes(needle))
          .slice(0, parseInt(opts.limit, 10) || 20);
        print(results, format(), ['name', 'latest', 'description']);
      } catch (e) {
        die((e as Error).message);
      }
    });

  registry.command('info <package>')
    .description('Show a package: its tags, versions and description')
    .action(async (name: string) => {
      try {
        const packument = await getPackument(registryClient(), name);
        print(
          {
            name: packument.name,
            description: packument.description ?? '',
            tags: packument['dist-tags'] ?? {},
            versions: Object.keys(packument.versions ?? {}),
          },
          format(),
        );
      } catch (e) {
        die((e as Error).message);
      }
    });

  registry.command('guide [tool]')
    .description('Show how to install from and publish to the registry (npm, pnpm, yarn, vercel, github-actions, cli)')
    .action((tool: string | undefined) => {
      const guides = findGuide(tool);
      if (Array.isArray(guides)) {
        if (guides.length === 0) die(`No guide for "${tool}".`);
        for (const guide of guides) {
          console.log(`\n${guide.tool} — ${guide.summary}`);
          for (const step of guide.steps) console.log(`  ${step}`);
        }
        return;
      }
      console.log(`\n${guides.tool} — ${guides.summary}`);
      for (const step of guides.steps) console.log(`  ${step}`);
    });

  registerRegistryWriteCommands(registry);

  program.addCommand(registry);
}
