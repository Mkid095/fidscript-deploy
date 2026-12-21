/**
 * CLI commands — applications (the platform's installable apps).
 * Mirrors sdk.applications.*; follows the patterns in deployments.ts.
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

export function registerApplicationsCommands(program: Command, ctx: CliContext): void {
  const apps = new Command('applications');
  apps.description('The platform’s installable applications');

  apps.command('list')
    .description('The application catalogue, and which are installed')
    .action(async () => {
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await sdk.applications.list();
        const items: any[] = res?.applications ?? [];
        for (const app of items) {
          const role = app.kind === 'core' ? '(core)' : app.installed ? '(installed)' : app.installable ? '(installable)' : '';
          console.log(`${String(app.title ?? app.id).padEnd(16)} ${app.id}  ${role}`);
        }
        if (items.length === 0) console.log('No applications visible.');
      } catch (e) { die(`List failed: ${(e as Error).message}`); }
    });

  apps.command('install <applicationId>')
    .description('Install an application on the platform')
    .action(async (applicationId: string) => {
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await sdk.applications.install(applicationId);
        console.log(`Install job ${res.install?.id ?? '(none)'} — status ${res.install?.status ?? '?'}`);
        console.log(`Watch it: fidscript applications status ${applicationId}`);
      } catch (e) { die(`Install failed: ${(e as Error).message}`); }
    });

  apps.command('status [applicationId]')
    .description('The install state — one application, or all of them')
    .action(async (applicationId?: string) => {
      const sdk = await loadSdk(ctx);
      try {
        if (applicationId) {
          const res: any = await sdk.applications.installStatus(applicationId);
          console.log(JSON.stringify(res, null, 2));
        } else {
          const res: any = await sdk.applications.installs();
          const items: any[] = res?.installs ?? [];
          for (const job of items) {
            console.log(`${(job.applicationId ?? '?').padEnd(20)} ${job.status}  ${job.error ? '(failed: ' + job.error + ')' : ''}`);
          }
          if (items.length === 0) console.log('No install jobs recorded.');
        }
      } catch (e) { die(`Status read failed: ${(e as Error).message}`); }
    });

  program.addCommand(apps);
}
