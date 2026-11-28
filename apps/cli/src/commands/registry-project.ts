/**
 * CLI commands — fidscript registry, at project level.
 *
 * The project's own slice of the shared registry: the account it connects,
 * the packages it chose, and the read of the registry that keeps its view
 * honest. These are *project* actions — the platform's own endpoints, with
 * the platform's own authentication — so they run against the API, the
 * same way every other project command does, and they never take a
 * registry password or token as an argument.
 */
import { Command } from 'commander';
import { FidscriptClient } from '@fidscript-deploy/sdk';
import { die, CliContext } from './cli-runtime-helpers';
import { print } from '../utils/output';

type Shape = Record<string, unknown>;

/** The client these routes need: the platform's, the project's. */
function platformClient(ctx: CliContext) {
  if (!ctx.apiUrl) die('No API URL configured — set FIDScript_API_URL or run `fidscript configure`');
  const apiKey = ctx.getApiKey() ?? die('Not logged in — run `fidscript login`');
  return new FidscriptClient({ apiKey, baseURL: ctx.apiUrl });
}

function projectOf(opts: { project?: string }, ctx: CliContext): string {
  const id = opts.project ?? ctx.loadConfig().currentProject;
  if (!id) die('No project — pass one or set the current one (`fidscript use <project>`).');
  return id;
}

export function registerRegistryProjectCommands(registry: Command, ctx: CliContext): void {
  registry
    .command('status [project]')
    .description('The project’s registry: connections, assignments, updates, notices')
    .action(async (projectArg: string | undefined, opts: { project?: string }) => {
      const projectId = projectOf({ project: projectArg }, ctx);
      const res = await platformClient(ctx)
        .get<Shape>(`/api/v1/projects/${projectId}/registry`)
        .catch((e) => die(`Registry status failed: ${(e as Error).message}`));
      print(res, 'json');
    });

  registry
    .command('connect [project]')
    .description('Connect the owner’s existing registry account to the project (verified against the registry)')
    .option('--email <email>', 'The account’s email')
    .option('--password <password>', 'The account’s password — read from the prompt when omitted, never from a file')
    .action(async (projectArg: string | undefined, opts: { project?: string; email?: string; password?: string }) => {
      const projectId = projectOf({ project: projectArg }, ctx);
      const email = opts.email ?? die('The account’s email is needed (--email).');
      const readline = await import('node:readline/promises');
      const rl = readline.createInterface({ input: process.stdin });
      const password =
        opts.password ??
        (await rl.question('Registry password (hidden; typed here, not a file): ')).trim();
      rl.close();
      const res = await platformClient(ctx)
        .post<Shape>(`/api/v1/projects/${projectId}/registry/accounts`, {
          mode: 'connect',
          email,
          password,
        })
        .catch((e) => die(`The registry did not accept the connection: ${(e as Error).message}`));
      print(res, 'json');
      console.log('The token is shown once, above: store it as FIDSCRIPT_REGISTRY_TOKEN. It is not written to any file by the CLI.');
    });

  registry
    .command('packages [project]')
    .description('What the registry holds, with the project’s choices marked')
    .option('--scope <scope>', 'Filter to a scope, e.g. @soostori')
    .action(async (projectArg: string | undefined, opts: { project?: string; scope?: string }) => {
      const projectId = projectOf({ project: projectArg }, ctx);
      const res = await platformClient(ctx)
        .get<Shape>(
          `/api/v1/projects/${projectId}/registry/catalogue${opts.scope ? `?scope=${encodeURIComponent(opts.scope)}` : ''}`,
        )
        .catch((e) => die(`The catalogue could not be read: ${(e as Error).message}`));
      print(res, 'json');
    });

  registry
    .command('assign <package> [project]')
    .description('Choose a registry package for the project — the explicit act that makes it the project’s')
    .option('--range <range>', 'The version range to hold, e.g. ^0.1.0')
    .action(async (packageName: string, projectArg: string | undefined, opts: { project?: string; range?: string }) => {
      const projectId = projectOf({ project: projectArg }, ctx);
      const res = await platformClient(ctx)
        .post<Shape>(`/api/v1/projects/${projectId}/registry/packages`, {
          packageName,
          ...(opts.range ? { versionRange: opts.range } : {}),
        })
        .catch((e) => die(`The package could not be assigned: ${(e as Error).message}`));
      print(res, 'json');
    });

  registry
    .command('unassign <package> [project]')
    .description('Stop choosing the package for the project (the registry keeps it)')
    .action(async (packageName: string, projectArg: string | undefined, opts: { project?: string }) => {
      const projectId = projectOf({ project: projectArg }, ctx);
      const res = await platformClient(ctx)
        .delete<Shape>(`/api/v1/projects/${projectId}/registry/packages/${encodeURIComponent(packageName)}`)
        .catch((e) => die(`The package could not be unassigned: ${(e as Error).message}`));
      print(res, 'json');
    });

  registry
    .command('sync [project]')
    .description('Read the registry now: the same pass the background watcher makes, on demand')
    .action(async (projectArg: string | undefined, opts: { project?: string }) => {
      const projectId = projectOf({ project: projectArg }, ctx);
      const res = await platformClient(ctx)
        .post<Shape>(`/api/v1/projects/${projectId}/registry/sync`, {})
        .catch((e) => die(`The registry could not be read: ${(e as Error).message}`));
      print(res, 'json');
    });
}
