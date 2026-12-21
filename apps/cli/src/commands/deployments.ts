/**
 * CLI commands — deployments.
 * Mirrors sdk.deployments.* methods; follows the patterns in fidscript.ts.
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

export function registerDeploymentsCommands(program: Command, ctx: CliContext): void {
  const dep = new Command('deployments');
  const cfg = ctx.loadConfig();

  dep.command('list')
    .description('List deployments for a project')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-o, --output <fmt>', 'Output: table | json | raw', cfg.outputFormat ?? 'table')
    .action(async (opts: { project?: string; output?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res: any = await sdk.deployments.list(projectId);
        const items: any[] = res?.deployments ?? [];
        const rows = items.map(d => ({
          id: d.id?.slice(0, 12), status: d.status,
          reason: d.failureReason || undefined,
          trigger: d.triggerSource || undefined,
          stage: d.stage || undefined,
          queuePosition: d.queuePosition || undefined,
          cutover: d.cutover ? { verdict: d.cutover.verdict, newContainer: d.cutover.newContainer, oldStillServing: d.cutover.oldStillServing } : undefined,
          registryPush: d.registryPushStatus || undefined,
          registryPushReason: d.registryPushReason || undefined,
          branch: d.branch ?? '-',
          commit: d.commitSha ? d.commitSha.slice(0, 7) : '-',
          url: d.deploymentUrl ?? '-',
          created: new Date(d.createdAt).toLocaleDateString(),
        }));
        const { print } = await import('../utils/output');
        print(rows, (opts.output ?? (program.opts().output as string) ?? cfg.outputFormat ?? 'table') as 'table' | 'json' | 'raw');
      } catch (e) { die(`List failed: ${(e as Error).message}`); }
    });

  dep.command('get <deploymentId>')
    .description('Show deployment details (status, commit, branch, build time, URL)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (deploymentId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const d: any = await sdk.deployments.get(projectId, deploymentId);
        console.log(`ID:           ${d.id}`);
        console.log(`Project:      ${d.projectId}`);
        console.log(`Status:       ${d.status}`);
        if (d.failureReason) console.log(`Reason:       ${d.failureReason}`);
        if (d.triggerSource) console.log(`Trigger:      ${d.triggerSource}`);
        if (d.stage) console.log(`Stage:        ${d.stage}`);
        if (d.queuePosition) console.log(`Queue:        position ${d.queuePosition}`);
        if (d.supersededBy) console.log(`Superseded:   by ${d.supersededBy}`);
        if (d.retriedFrom) console.log(`Retried from: ${d.retriedFrom}`);
        if (d.startedAt) console.log(`Started:      ${d.startedAt}`);
        if (d.buildDurationMs != null) {
          const sec = Math.round(d.buildDurationMs / 1000);
          console.log(`Build time:   ${sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`}`);
        }
        if (d.cutover) {
          const c = d.cutover;
          console.log(`Cutover:      ${c.verdict} — new container ${c.newContainer.healthy ? 'up and healthy' : c.newContainer.running ? 'up, not healthy yet' : 'down'}, old still serving: ${c.oldStillServing ? 'yes' : 'no'}, in cutover ${(c.waitingMs / 60000).toFixed(1)} min`);
        }
        console.log(`Branch:       ${d.branch ?? '-'}`);
        console.log(`Commit:       ${d.commitSha ?? '-'}`);
        if (d.commitMessage) console.log(`Message:      ${d.commitMessage}`);
        console.log(`Source:       ${d.sourceType ?? '-'}${d.sourceUrl ? ` (${d.sourceUrl})` : ''}`);
        console.log(`Image:        ${d.imageTag ?? '-'}`);
        if (d.registryPushStatus) {
          console.log(`Registry:     push ${d.registryPushStatus}${d.registryPushStatus === 'pushed' && d.registryPushTag ? ` (${d.registryPushTag})` : ''}${d.registryPushStatus !== 'pushed' && d.registryPushReason ? ` — ${d.registryPushReason}` : ''}`);
        }
        console.log(`URL:          ${d.deploymentUrl ?? '-'}`);
        // C6 — the env-var NAMES this build actually received (never the
        // values): Build env = the pool the build stage inlined into the
        // bundle; Runtime env = what the running container gets. This is
        // how VITE_* inlining is confirmed without disassembling the
        // shipped JS.
        if (Array.isArray(d.buildEnvKeys) && d.buildEnvKeys.length)
          console.log(`Build env:  ${d.buildEnvKeys.join(', ')}`);
        else
          console.log(`Build env:  (none — nothing was inlined at build time)`);
        if (Array.isArray(d.runtimeEnvKeys) && d.runtimeEnvKeys.length)
          console.log(`Runtime env: ${d.runtimeEnvKeys.join(', ')}`);
        console.log(`Created:      ${d.createdAt}`);
        console.log(`Completed:    ${d.completedAt ?? '(running)'}`);
        if (d.rolledBackToId) console.log(`Rolled back:  ${d.rolledBackToId}`);
        if (d.createdBy) console.log(`Created by:   ${d.createdBy}`);
      } catch (e) { die(`Get failed: ${(e as Error).message}`); }
    });

  dep.command('logs <deploymentId>')
    .description('Fetch recent build/deploy logs')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-f, --follow', 'Poll for new logs every 2s (until Ctrl+C)', false)
    .option('--lines <n>', 'Number of trailing lines to keep on follow', '200')
    .action(async (deploymentId: string, opts: { project?: string; follow?: boolean; lines?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      const printOnce = (logs: string) => {
        if (!logs) console.log('(no logs yet)');
        else process.stdout.write(logs.endsWith('\n') ? logs : `${logs}\n`);
      };

      try {
        if (!opts.follow) {
          const res: any = await sdk.deployments.getLogs(projectId, deploymentId);
          printOnce(typeof res === 'string' ? res : (res?.logs ?? ''));
          return;
        }

        let lastLen = 0;
        const keep = parseInt(opts.lines ?? '200', 10);
        console.log(`Following deployment ${deploymentId} (Ctrl+C to stop)...`);
        const interval = setInterval(async () => {
          try {
            const res: any = await sdk.deployments.getLogs(projectId, deploymentId);
            const full: string = typeof res === 'string' ? res : (res?.logs ?? '');
            if (full.length > lastLen) {
              process.stdout.write(full.slice(lastLen));
              lastLen = full.length;
            } else if (full.length < lastLen) {
              // logs rotated (e.g. truncated by server); reset and reprint last N
              const lines = full.split('\n');
              const tail = lines.slice(-keep).join('\n');
              process.stdout.write('\n--- log rotated ---\n' + tail + '\n');
              lastLen = full.length;
            }
          } catch (e) {
            console.error(`Poll failed: ${(e as Error).message}`);
          }
        }, 2000);

        const stop = () => { clearInterval(interval); process.exit(0); };
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
      } catch (e) { die(`Logs fetch failed: ${(e as Error).message}`); }
    });

  dep.command('create')
    .description('Trigger a deployment build (async — poll `deployments get <id>` for the result)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-s, --source <type>', 'git | archive', 'git')
    .option('-u, --url <gitUrl>', 'The git repository URL')
    .option('-b, --branch <branch>', 'The branch to build')
    .option('--env <KEY=VALUE...>', 'Environment variables for this build, repeatable')
    .action(async (opts: { project?: string; source: string; url?: string; branch?: string; env?: string[] }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      const envVars: Record<string, string> = {};
      for (const pair of opts.env ?? []) {
        const idx = pair.indexOf('=');
        if (idx === -1) die(`--env expects KEY=VALUE, got "${pair}"`);
        envVars[pair.slice(0, idx)] = pair.slice(idx + 1);
      }
      try {
        const d: any = await sdk.deployments.create(projectId, {
          source: opts.source === 'git'
            ? { type: 'git', git: { url: opts.url, branch: opts.branch } }
            : { type: 'archive' },
          ...(Object.keys(envVars).length > 0 ? { envVars } : {}),
        });
        console.log(`Deployment ${d.id?.slice(0, 12)} queued — status ${d.status}`);
        console.log(`Watch it: fidscript deployments get ${d.id} -p ${projectId}`);
      } catch (e) { die(`Create failed: ${(e as Error).message}`); }
    });

  dep.command('stop <deploymentId>')
    .description('Stop a running deployment')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (deploymentId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const d: any = await sdk.deployments.stop(projectId, deploymentId);
        console.log(`Stopped deployment ${deploymentId} — status ${d.status}`);
      } catch (e) { die(`Stop failed: ${(e as Error).message}`); }
    });

  dep.command('restart <deploymentId>')
    .description('Restart a stopped deployment')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (deploymentId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const d: any = await sdk.deployments.restart(projectId, deploymentId);
        console.log(`Restarted deployment ${deploymentId} — status ${d.status}`);
      } catch (e) { die(`Restart failed: ${(e as Error).message}`); }
    });

  dep.command('rollback <deploymentId>')
    .description('Roll a deployment back to an earlier one')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-t, --target <deploymentId>', 'The deployment to roll back to (the previous one, when omitted)')
    .action(async (deploymentId: string, opts: { project?: string; target?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const d: any = await sdk.deployments.rollback(projectId, deploymentId, opts.target);
        console.log(`Rolled back — status ${d.status}${d.rolledBackToId ? `, to ${d.rolledBackToId}` : ''}`);
      } catch (e) { die(`Rollback failed: ${(e as Error).message}`); }
    });

  dep.command('cancel <deploymentId>')
    .description('Cancel a queued deployment (the queue behind it moves), or clear a stuck cutover')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (deploymentId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const d: any = await sdk.deployments.cancel(projectId, deploymentId);
        console.log(`Cancelled — status ${d.status}${d.failureReason ? `: ${d.failureReason}` : ''}`);
      } catch (e) { die(`Cancel failed: ${(e as Error).message}`); }
    });

  dep.command('finalize <deploymentId>')
    .description('Finish a stuck cutover when the new container is healthy')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (deploymentId: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const d: any = await sdk.deployments.finalize(projectId, deploymentId);
        console.log(`Finalized — status ${d.status}${d.deploymentUrl ? `: ${d.deploymentUrl}` : ''}`);
      } catch (e) { die(`Finalize failed: ${(e as Error).message}`); }
    });

  dep.command('destroy <deploymentId>')
    .description('Delete a deployment (its container and records)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--yes', 'Do not ask for confirmation')
    .action(async (deploymentId: string, opts: { project?: string; yes?: boolean }) => {
      if (!opts.yes) {
        console.log(`This deletes deployment ${deploymentId} and its container.`);
        const answer = await new Promise<string>((resolve) => {
          const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stdout });
          rl.question('Delete it? [y/N]: ', resolve);
        });
        if (answer.trim().toLowerCase() !== 'y') { console.log('Left alone.'); return; }
      }
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res: any = await sdk.deployments.destroy(projectId, deploymentId);
        console.log(res?.success ? 'Deleted.' : 'Delete was not confirmed by the platform.');
      } catch (e) { die(`Delete failed: ${(e as Error).message}`); }
    });

  dep.command('build-config')
    .description('Read (or replace with --set) the project build config')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--set <json>', 'A new build config, as JSON, written instead of the current one')
    .action(async (opts: { project?: string; set?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        if (opts.set) {
          let parsed: unknown;
          try { parsed = JSON.parse(opts.set); } catch { die('--set must be JSON'); }
          const res: any = await sdk.deployments.updateBuildConfig(projectId, parsed);
          console.log(JSON.stringify(res, null, 2));
        } else {
          const res: any = await sdk.deployments.getBuildConfig(projectId);
          console.log(JSON.stringify(res, null, 2));
        }
      } catch (e) { die(`Build config failed: ${(e as Error).message}`); }
    });

  // Preview what the platform would build, without deploying: clone the repo
  // shallowly, run framework detection, and show the BuildPlan.
  dep.command('detect <gitUrl>')
    .description('Preview the build plan for a git URL (framework, commands, port) — no deploy')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-b, --branch <branch>', 'The branch to detect')
    .action(async (gitUrl: string, opts: { project?: string; branch?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const plan: any = await (sdk.deployments as any).detect(projectId, {
          gitUrl,
          ...(opts.branch ? { branch: opts.branch } : {}),
        });
        console.log(`Framework:    ${plan.frameworkLabel ?? plan.framework ?? '—'}${plan.frameworkVersion ? ` (${plan.frameworkVersion})` : ''}`);
        console.log(`Build:        ${plan.buildCommand ?? '—'}`);
        console.log(`Start:        ${plan.startCommand ?? '—'}`);
        console.log(`Output dir:   ${plan.outputDirectory ?? '—'}`);
        console.log(`Port:         ${plan.port ?? '—'}`);
        console.log(`Runtime:      ${plan.runtime ?? '—'}`);
        if (plan.monorepo) console.log(`Monorepo:     ${plan.monorepo}`);
        console.log('\nThat is what a deploy of this URL would build. Trigger one with: fidscript deployments deploy -u ' + gitUrl);
      } catch (e) { die(`Detect failed: ${(e as Error).message}`); }
    });

  // A manual trigger, the way CI calls it: `vercel deploy` shape. Trigger a
  // build from a ref (branch tip) or an exact commit, and — with `--watch` —
  // stream its log until it lands, like `vercel deploy` does. This is the
  // operator's path when a push webhook was dropped: rebuild on demand.
  dep.command('deploy')
    .description('Trigger a build from a ref or commit, and watch it to completion')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('-b, --branch <branch>', 'The branch to build', '')
    .option('--ref <sha>', 'Build this exact commit instead of the branch tip', '')
    .option('-u, --url <gitUrl>', 'The git repository URL (the project source when omitted)')
    .option('--env <KEY=VALUE...>', 'Environment variables for this build, repeatable', [])
    .option('--watch', 'Stream the build log until it succeeds or fails', false)
    .action(async (opts: { project?: string; branch?: string; ref?: string; url?: string; env?: string[]; watch?: boolean }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      const envVars: Record<string, string> = {};
      for (const pair of (opts.env ?? []) as string[]) {
        const idx = pair.indexOf('=');
        if (idx === -1) die(`--env expects KEY=VALUE, got "${pair}"`);
        envVars[pair.slice(0, idx)] = pair.slice(idx + 1);
      }
      try {
        const d: any = await sdk.deployments.create(projectId, {
          source: {
            type: 'git',
            git: {
              ...(opts.url ? { url: opts.url } : {}),
              ...(opts.branch ? { branch: opts.branch } : {}),
              ...(opts.ref ? { sha: opts.ref } : {}),
            },
          },
          ...(opts.branch ? { branch: opts.branch } : {}),
          ...(opts.ref ? { commitSha: opts.ref } : {}),
          ...(Object.keys(envVars).length > 0 ? { envVars } : {}),
        });
        console.log(`Deployment ${d.id?.slice(0, 12)} queued — status ${d.status}`);
        if (opts.ref) console.log(`Building commit ${opts.ref} (exact), not the branch tip`);

        if (!opts.watch) {
          console.log(`Watch it: fidscript deployments get ${d.id} -p ${projectId}`);
          return;
        }

        // Stream the build log to the terminal until it lands, the way
        // `vercel deploy` does — the operator sees the failure line where
        // it happened instead of a finished status.
        let lastLen = 0;
        console.log(`\nStreaming the build log…\n`);
        const interval = setInterval(async () => {
          try {
            const res: any = await sdk.deployments.getLogs(projectId, d.id);
            const full: string = typeof res === 'string' ? res : (res?.logs ?? '');
            if (full.length > lastLen) {
              process.stdout.write(full.slice(lastLen));
              lastLen = full.length;
            }
            const status: any = await sdk.deployments.get(projectId, d.id);
            const terminal = ['SUCCESS', 'READY', 'FAILED', 'STOPPED', 'CANCELLED'].includes(
              status.status?.toUpperCase(),
            );
            if (terminal) {
              clearInterval(interval);
              const remaining = full.slice(lastLen);
              if (remaining) process.stdout.write(remaining);
              process.stdout.write('\n');
              console.log(`\nDeployment ${d.id?.slice(0, 12)} finished: ${status.status}`);
              if (status.status?.toUpperCase() === 'FAILED') {
                const tail = full.split('\n').filter((l: string) => /\[error\]|ERR!|FATAL|command failed/i.test(l)).slice(-6);
                if (tail.length) {
                  console.log('\nThe failure line(s):');
                  for (const line of tail) console.log(`  ${line}`);
                }
              }
              process.exit(0);
            }
          } catch {
            /* a poll that misses one beat is fine — the next one catches up */
          }
        }, 3000);
        process.on('SIGINT', () => { clearInterval(interval); process.exit(0); });
      } catch (e) { die(`Deploy failed: ${(e as Error).message}`); }
    });

  // The webhook delivery record: every push the edge saw, what the gate did
  // with it, and — for the accepted ones — the build it started and how that
  // build ended. This is what makes a silently-dropped push detectable: the
  // operator reads the record instead of diffing the live site.
  dep.command('deliveries')
    .description('The project’s GitHub webhook deliveries — received / accepted / built / failed')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .option('--limit <n>', 'How many deliveries to read', '20')
    .action(async (opts: { project?: string; limit: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res: any = await sdk.deployments.webhookDeliveries(projectId, { limit: Number(opts.limit) || 20 });
        if (res.lastEvent) {
          console.log(`Last event: ${res.lastEvent.outcome} @ commit ${res.lastEvent.commitSha?.slice(0, 7)} (${res.lastEvent.processedAt})`);
        }
        if (res.lastDeployedCommit) {
          console.log(`Live commit: ${res.lastDeployedCommit}`);
        }
        if (!res.deliveries?.length) {
          console.log('\nNo webhook deliveries recorded for this project — the edge has not seen a push (or none is registered).');
          return;
        }
        for (const d of res.deliveries) {
          const dep = d.deployment;
          const buildPart =
            dep && dep.status
              ? ` → build ${dep.status}${dep.error ? ` (${dep.error.slice(0, 80)})` : ''}`
              : '';
          console.log(`${d.processedAt}  ${d.outcome.padEnd(18)} ${d.commitSha?.slice(0, 7)}${buildPart}`);
        }
        console.log(`\n${res.deliveries.length} delivery${res.deliveries.length === 1 ? '' : 'ies'}, newest first.`);
      } catch (e) { die(`Deliveries read failed: ${(e as Error).message}`); }
    });

  // The push-to-deploy pipeline as one read: connected account, webhook,
  // auto-deploy gate, and the commit that is live. The answer to "why did my
  // push not deploy" is always in one of these three places.
  dep.command('git-status')
    .description('Push-to-deploy pipeline: GitHub connected? webhook registered? auto-deploy on? what is live?')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res: any = await (sdk.deployments as any).gitStatus(projectId);
        const lines: string[] = [];
        lines.push(`GitHub account   ${res.connected ? res.account : 'NOT CONNECTED — run: fidscript github connect'}`);
        if (res.tokenNote) lines.push(`                 ${res.tokenNote}`);
        lines.push(`Repository       ${res.repository ?? '—'}`);
        lines.push(`Branch           ${res.branch ?? '—'}`);
        lines.push(`Webhook          ${res.webhook?.registered ? `registered${res.webhook?.hookId ? ` (#${res.webhook.hookId})` : ''}` : 'NOT REGISTERED — run: fidscript deployments reconnect-webhook'}`);
        lines.push(`Auto-deploy      ${res.autoDeploy ? 'ON — every push to the branch builds' : 'OFF — run: fidscript deployments auto-deploy on'}`);
        lines.push(`Live commit      ${res.lastDeployedCommit?.slice(0, 7) ?? '—'}`);
        if (res.lastCommit && res.lastCommit.sha !== res.lastDeployedCommit) lines.push(`Newest commit    ${res.lastCommit.sha.slice(0, 7)} — not live yet (auto-deploy is the gate)`);
        console.log(lines.join('\n'));
      } catch (e) { die(`Git status read failed: ${(e as Error).message}`); }
    });

  // The auto-deploy gate: on = every push to the branch builds and ships.
  dep.command('auto-deploy <on|off>')
    .description('Push-to-deploy gate: on = every push to the deploy branch builds automatically')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (state: string, opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      if (state !== 'on' && state !== 'off') die('State is "on" or "off"');
      try {
        const res: any = await (sdk.deployments as any).setAutoDeploy(projectId, state === 'on');
        console.log(state === 'on'
          ? 'Auto-deploy ON — every push to the deploy branch now builds and ships. No manual deploy needed.'
          : 'Auto-deploy OFF — pushes are ignored. Deploy manually: fidscript deployments deploy');
      } catch (e) { die(`Auto-deploy change failed: ${(e as Error).message}`); }
    });

  // Webhook repair: re-register the push webhook when GitHub lost it.
  dep.command('reconnect-webhook')
    .description('Register the GitHub push webhook again (when GitHub has lost it)')
    .option('-p, --project <id>', 'Project ID', cfg.currentProject ?? '')
    .action(async (opts: { project?: string }) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project or set currentProject)');
      try {
        const res: any = await (sdk.deployments as any).reconnectWebhook(projectId);
        console.log(`Webhook re-registered: ${res.repository} (hook #${res.hookId})`);
      } catch (e) { die(`Reconnect failed: ${(e as Error).message}`); }
    });

  program.addCommand(dep);
}
