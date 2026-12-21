/**
 * CLI commands — functions (edge runtime).
 * Mirrors sdk.functions.* methods; follows the patterns in fidscript.ts.
 * `functions logs` lives in functions-logs.ts to keep this orchestrator under
 * the ANPAS 150-line limit; shared helpers in functions-helpers.ts.
 */
import { Command } from 'commander';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { die, loadSdk } from './functions-helpers';
import type { CliContext } from './functions-helpers';
import { addFunctionLogsCommand } from './functions-logs';

export { loadSdk };
export type { CliContext } from './functions-helpers';

/**
 * Resolve the code to deploy: a single --file is deployed as-is; a --dir is
 * bundled first. Functions run sandboxed with no network by default and no
 * node_modules (a host can opt a box into egress — the runner's
 * FUNCTIONS_SANDBOX_NETWORK — but never a local module tree), so a
 * directory's entry point is bundled into one self-contained file with
 * esbuild (TS/TSX + relative imports inlined). npm:/https: imports CANNOT be
 * bundled offline and are left as-is (they fail at runtime unless the host
 * enables egress); for those, pre-bundle with your own toolchain.
 *
 * Bundled code is minified by default (R3): un-minified bundles of a few
 * libraries run to ~1.5MB and are the common reason a deploy was rejected.
 * --no-minify keeps the readable output when the size is not the issue.
 */
async function resolveCode(opts: { file?: string; dir?: string; entry?: string; minify?: boolean }, name: string): Promise<string> {
  if (opts.file) return fs.readFileSync(opts.file, 'utf8');
  if (opts.dir) {
    let entry = opts.entry
      ? path.resolve(opts.dir, opts.entry)
      : [path.join(opts.dir, 'index.ts'), path.join(opts.dir, 'index.js'), path.join(opts.dir, 'main.ts'), path.join(opts.dir, 'main.js')]
          .find((p) => fs.existsSync(p));
    if (!entry) die(`No entry found in ${opts.dir} (pass --entry <file> or add index.ts/index.js/main.ts/main.js)`);
    let esbuild: typeof import('esbuild');
    try {
      esbuild = await import('esbuild');
    } catch {
      die('esbuild is unavailable in this CLI install — pass --file with a pre-bundled single file instead');
    }
    // Minify unless told otherwise: that is what keeps a bundled deploy under
    // the size limit. A --no-minify run that comes out large will say so.
    const minify = opts.minify !== false;
    const result = await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      target: 'node20',
      mainFields: ['main', 'module'],
      minify,
      logLevel: 'silent',
    });
    const out = result.outputFiles[0];
    if (!out) die('esbuild produced no output');
    const kb = Math.round(out.text.length / 1024);
    console.error(`Bundled ${path.basename(entry)} → ${kb} KB single-file deploy${minify ? ' (minified)' : ''}`);
    // The API raises its body limit to 10MB, so the old ~100KB wall is gone;
    // this only warns if you are genuinely close to it.
    if (out.text.length > 8 * 1024 * 1024) console.error(`  warning: ${kb} KB is close to the 10 MB limit — split the function or drop the heaviest import`);
    return out.text;
  }
  die('Pass --file <handler> or --dir <function-dir> [--entry <file>]');
}

async function resolveTarget(sdk: any, projectId: string, nameOrId: string): Promise<string> {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(nameOrId)) return nameOrId;
  const all: any[] = await sdk.functions.list(projectId).catch(() => []);
  const match = all.find((f: any) => f.name === nameOrId || f.id === nameOrId);
  if (!match) die(`No function named "${nameOrId}" in this project`);
  return match.id;
}

export function registerFunctionsCommands(program: Command, ctx: CliContext): void {
  const fn = new Command('functions');
  const cfg = ctx.loadConfig();

  fn.command('list')
    .description('List functions in a project')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-o, --output <fmt>', 'Output: table | json | raw', cfg.outputFormat ?? 'table')
    .action(async (opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const raw = await sdk.functions.list(projectId);
        const items: any[] = Array.isArray(raw) ? raw : [];
        const rows = items.map((f: any) => ({
          id: f.id?.slice(0, 12), name: f.name, runtime: f.runtime,
          status: f.status, created: new Date(f.createdAt).toLocaleDateString(),
        }));
        const { print } = await import('../utils/output');
        print(rows, (opts.output ?? (program.opts().output as string) ?? cfg.outputFormat ?? 'table') as 'table' | 'json' | 'raw',
          ['id', 'name', 'runtime', 'status']);
      } catch (e) { die(`List failed: ${(e as Error).message}`); }
    });

  fn.command('get <functionId>')
    .description('Get a single function by ID')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (functionId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const f: any = await sdk.functions.get(projectId, functionId);
        console.log(`Name:     ${f.name}`);
        console.log(`ID:       ${f.id}`);
        console.log(`Runtime:  ${f.runtime}`);
        console.log(`Status:   ${f.status}`);
        console.log(`Created:  ${f.createdAt}`);
        if (f.currentVersion) console.log(`Version:  ${f.currentVersion}`);
        if (f.entryPoint) console.log(`Entry:    ${f.entryPoint}`);
      } catch (e) { die(`Get failed: ${(e as Error).message}`); }
    });

  fn.command('create <name>')
    .description('Create a new function')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .requiredOption('-r, --runtime <runtime>', 'Runtime (nodejs or python — the platform rejects deno)')
    .option('--memory <mb>', 'Memory in MB', (v) => parseInt(v, 10))
    .option('--timeout <seconds>', 'Timeout in seconds', (v) => parseInt(v, 10))
    .option('--entry <dot.path>', 'Entry point (dotted, e.g. index.handler)', undefined)
    .option('--env <KEY=VALUE>', 'Environment variable, repeatable (stored encrypted)', (v, prev: string[]) => [...prev, v], [])
    .action(async (name: string, opts: { project?: string; runtime: string; memory?: number; timeout?: number; entry?: string; env?: string[] }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      let envVars: Record<string, string> | undefined;
      if (opts.env && opts.env.length > 0) {
        envVars = {};
        for (const pair of opts.env) {
          const eq = pair.indexOf('=');
          if (eq < 1) die(`--env expects KEY=VALUE, got "${pair}"`);
          envVars[pair.slice(0, eq)] = pair.slice(eq + 1);
        }
      }
      try {
        const f: any = await sdk.functions.create(projectId, {
          name, runtime: opts.runtime, memoryMb: opts.memory, timeoutSeconds: opts.timeout,
          ...(opts.entry ? { entryPoint: opts.entry } : {}),
          ...(envVars ? { envVars } : {}),
        });
        console.log(`Created function ${f.id}: ${f.name} (status: ${f.status})${envVars ? `, env: ${Object.keys(envVars).join(', ')}` : ''}`);
      } catch (e) { die(`Create failed: ${(e as Error).message}`); }
    });

  fn.command('deploy <nameOrId>')
    .description('Deploy function code (single file, or a directory bundled via esbuild)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--file <path>', 'Deploy this file as-is (handler source)')
    .option('--dir <path>', 'Bundle this directory first (TS/TSX + relative imports inlined)')
    .option('--entry <file>', 'Entry file inside --dir (default: index.ts|index.js|main.ts|main.js)')
    .option('--minify', 'Minify the --dir bundle (on by default — this is what keeps it under the size limit)')
    .option('--no-minify', 'Keep the --dir bundle readable (skip minification)')
    .option('--version <v>', 'Version tag (defaults to timestamp)')
    .option('--entry-point <dot.path>', 'Entry point exported by the bundle (default: handler)')
    .action(async (nameOrId: string, opts: { project?: string; file?: string; dir?: string; entry?: string; minify?: boolean; version?: string; entryPoint?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const code = await resolveCode(opts, nameOrId);
      const target = await resolveTarget(sdk as any, projectId, nameOrId);
      try {
        const res: any = await sdk.functions.deploy(projectId, target, code, opts.version);
        console.log(`Deployed ${nameOrId} → ${target} (version ${res?.version ?? opts.version ?? 'auto'})`);
        if (opts.entryPoint) {
          // entryPoint travels on update, not deploy — apply it so the next
          // invoke resolves the right export (e.g. index.handler).
          await sdk.functions.update(projectId, target, { entryPoint: opts.entryPoint } as any);
          console.log(`Entry point set to ${opts.entryPoint}`);
        }
      } catch (e) { die(`Deploy failed: ${(e as Error).message}`); }
    });

  fn.command('public <nameOrId>')
    .description('Enable/disable the function\'s public URL (browser/mobile call it directly with their own user token)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--off', 'Disable the public URL (clears the token)')
    .option('--cors <origins>', 'Comma-separated CORS origins for the public route', '*')
    .action(async (nameOrId: string, opts: { project?: string; off?: boolean; cors?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const target = await resolveTarget(sdk as any, projectId, nameOrId);
      const res: any = await (sdk.functions as any).setPublicAccess(projectId, target, {
        isPublic: !opts.off,
        publicCors: opts.off ? undefined : opts.cors,
      });
      if (opts.off) {
        console.log(`Public access disabled for ${nameOrId}`);
      } else {
        // The full URL a browser or app calls, not just the path: the API
        // base this CLI is logged in against is the one the route is served on.
        const base = (ctx.apiUrl ?? '').replace(/\/+$/, '');
        console.log(`Public URL: POST ${base}/api/v1/public/functions/${res.publicToken}`);
        console.log(`CORS: ${res.publicCors ?? '*'} — the caller's own Authorization header is passed to the function`);
        console.log(`The token is stable: re-running this (or changing only the CORS list) keeps it.`);
      }
    });

  fn.command('delete <functionId>')
    .description('Delete a function (prompts for confirmation)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-y, --yes', 'Skip confirmation prompt')
    .action(async (functionId: string, opts: { project?: string; yes?: boolean }) => {
      if (!opts.yes) {
        const answer = await new Promise<string>((resolve) => {
          process.stdout.write(`Delete function ${functionId}? [y/N] `);
          process.stdin.once('data', (d) => resolve(d.toString().trim().toLowerCase()));
        });
        if (answer !== 'y' && answer !== 'yes') { console.log('Cancelled.'); return; }
      }
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        await sdk.functions.delete(projectId, functionId);
        console.log(`Deleted function ${functionId}`);
      } catch (e) { die(`Delete failed: ${(e as Error).message}`); }
    });

  fn.command('invoke <functionId>')
    .description('Invoke a function with a JSON payload')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--payload <json>', 'Payload as JSON string', '{}')
    .action(async (functionId: string, opts: { project?: string; payload?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      let payload: unknown;
      try { payload = opts.payload ? JSON.parse(opts.payload) : {}; }
      catch { die('--payload must be valid JSON, e.g. \'{"name":"world"}\''); }
      try {
        const res: any = await sdk.functions.invoke(projectId, functionId, payload);
        console.log(JSON.stringify(res.result ?? res, null, 2));
      } catch (e) { die(`Invoke failed: ${(e as Error).message}`); }
    });

  addFunctionLogsCommand(fn, ctx);

  program.addCommand(fn);
}
