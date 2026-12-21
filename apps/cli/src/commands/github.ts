/**
 * CLI commands — the GitHub connection behind push-to-deploy.
 *
 * The auto-deploy pipeline has three moving parts, all reachable from here:
 *
 *   1. The connection      — `fidscript github connect` stores a GitHub
 *      token on the account; every later clone of a private repo and every
 *      webhook registration rides on it.
 *   2. The webhook        — registered automatically when a deployment is
 *      created from a GitHub source; `deployments reconnect-webhook` repairs
 *      it when GitHub has lost it.
 *   3. The auto-deploy gate — `deployments auto-deploy on|off`; the project
 *      deploys the branch on every push while it is on.
 *
 * `deployments git-status` reads the whole pipeline as one picture:
 * connected? webhook registered? auto-deploy on? what commit is live?
 */
import { Command } from 'commander';
import { die, loadSdk } from './functions-helpers';
import type { CliContext } from './functions-helpers';

export function registerGithubCommands(program: Command, ctx: CliContext): void {
  const gh = new Command('github');
  const cfg = ctx.loadConfig();

  gh.command('status')
    .description('The GitHub account connection on this login')
    .action(async () => {
      const sdk = await loadSdk(ctx);
      try {
        const s: any = await (sdk as any).github.status();
        console.log(JSON.stringify({
          connected: s.connected,
          username: s.username ?? null,
          scopes: s.scopes ?? null,
          note: s.connected
            ? 'The connection is used by every deployment you make — clones of private repos and webhook registration.'
            : 'No GitHub connection. Connect one to deploy private repositories and enable push-to-deploy.',
        }, null, 2));
      } catch (e) { die(`GitHub status failed: ${(e as Error).message}`); }
    });

  gh.command('connect')
    .description('Connect a GitHub account with a personal access token (stored encrypted, never returned). Least-privilege: use the dashboard’s OAuth instead')
    .option('--token <pat>', 'The personal access token — classic (repo + admin:repo_hook) or fine-grained (Contents + Web hooks, repo-scoped)')
    .action(async (opts: { token?: string }) => {
      const sdk = await loadSdk(ctx);
      let token = opts.token;
      if (!token) {
        process.stdout.write('GitHub personal access token (repo scope): ');
        const line = await new Promise<string>((resolve) => {
          process.stdin.once('data', (d) => resolve(d.toString().trim()));
        });
        token = line;
      }
      if (!token) die('No token supplied — pass --token <pat>');
      try {
        const res: any = await (sdk as any).github.connectWithToken(token);
        console.log(`Connected as ${res.username} (scopes: ${res.scopes ?? 'unknown'})`);
        console.log('Private clones and push webhooks now use this account. The token is stored encrypted and is not shown again.');
        console.log('\nMinimum scopes (drop anything broader):');
        console.log('  · least-privilege — the dashboard’s GitHub connect (Settings → Integrations): a repo-scoped GitHub App, no PAT, no org-admin.');
        console.log('  · classic PAT — `repo` (clone private repos) + `admin:repo_hook` (register the push webhook). Not org-admin, not delete_repo.');
        console.log('  · fine-grained PAT — repo-scoped, `Contents: read` + `Web hooks`; it clones but cannot register the webhook, so keep the OAuth/App path for push-to-deploy.');
      } catch (e) { die(`GitHub connect failed: ${(e as Error).message}`); }
    });

  gh.command('disconnect')
    .description('Remove the GitHub account connection (revokes the stored token)')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (opts: { yes?: boolean }) => {
      if (!opts.yes) {
        const answer = await new Promise<string>((resolve) => {
          process.stdout.write('Disconnect GitHub? The stored token is revoked. [y/N] ');
          process.stdin.once('data', (d) => resolve(d.toString().trim().toLowerCase()));
        });
        if (answer !== 'y' && answer !== 'yes') { console.log('Cancelled.'); return; }
      }
      const sdk = await loadSdk(ctx);
      try {
        await (sdk as any).github.disconnect();
        console.log('GitHub connection removed.');
      } catch (e) { die(`Disconnect failed: ${(e as Error).message}`); }
    });

  gh.command('repos')
    .description("The repositories the connected account can deploy")
    .option('-p, --project <id>', 'Project ID (unused — repositories are account-level)', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      void opts;
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await (sdk as any).github.listRepos();
        for (const r of res.repos ?? []) {
          console.log(`${r.private ? 'P' : ' '} ${r.full_name.padEnd(40)} ${r.default_branch}${r.description ? `  ${r.description}` : ''}`);
        }
        console.log(`\n${(res.repos ?? []).length} of ${res.total} shown.`);
      } catch (e) { die(`Repository list failed: ${(e as Error).message}`); }
    });

  gh.command('branches <owner/repo>')
    .description('The branches of a repository')
    .action(async (full: string) => {
      const m = full.match(/^([^/]+\/[^/]+?)(\.git)?$/i);
      if (!m) die('Expected owner/repo, e.g. acme/site');
      const sdk = await loadSdk(ctx);
      try {
        const res: any = await (sdk as any).github.listBranches(m[1].split('/')[0], m[1].split('/')[1]);
        for (const b of res ?? []) console.log(`${b.name}  ${b.commit?.sha?.slice(0, 7) ?? ''}`);
      } catch (e) { die(`Branch list failed: ${(e as Error).message}`); }
    });

  program.addCommand(gh);
}
