/**
 * CLI email — egress ops (the outbound hand-off health + dead-letter drain).
 *
 * `email egress-health` runs the platform's live SMTP-submission credential
 * check and tells you whether outbound delivery is actually working right now
 * (a 535 means the egress credential is out of sync and the queue is dead).
 * `email retry-dead` re-enqueues a project's DEAD outbound messages so they
 * deliver once the credential is fixed. Both wrap the API's
 * projects/:id/email/egress-health + .../messages/retry-dead (not in the SDK
 * yet, so reached via the raw client).
 */
import { Command } from 'commander';
import { CliContext, die, printTable } from './email-helpers';
import { rawClient } from './cli-runtime-helpers';
import { confirmDelete } from './domains-helpers';

export function addEmailEgressCommands(emailCmd: Command, ctx: CliContext, output: string): void {
  const proj = '-p, --project <id>';

  emailCmd
    .command('egress-health')
    .description('Check the live SMTP-submission credential the platform uses for outbound mail')
    .option(proj, 'Project ID (scope for the check)')
    .option('-o, --output <fmt>', 'table | json')
    .action(async (opts: { project?: string; output?: string }) => {
      const projectId = opts.project ?? die('No project ID (--project)');
      const client = await rawClient(ctx);
      try {
        const res = (await client.get(`/api/v1/projects/${projectId}/email/egress-health`)) as unknown as {
          ok: boolean;
          user: string;
          passwordSource: string;
          host?: string;
          port?: number;
          verification?: string;
          error?: string;
        };
        if (res.ok) {
          console.log(`✓ Egress OK — submission login ${res.user} authenticates (${res.verification}).`);
          console.log(`  source: ${res.passwordSource}`);
        } else {
          console.log(`✗ Egress DOWN — submission login ${res.user} was rejected.`);
          console.log(`  source: ${res.passwordSource}`);
          console.log(`  error:  ${res.error}`);
          console.log('  Fix the credential (Stalwart recovery-admin / SMTP_SUBMISSION_PASS), then run: fidscript email retry-dead');
        }
      } catch (e) {
        die(`Egress check failed: ${(e as Error).message}`);
      }
    });

  emailCmd
    .command('retry-dead')
    .description("Re-enqueue a project's DEAD outbound messages so they deliver once egress is fixed")
    .option(proj, 'Project ID')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (opts: { project?: string; yes?: boolean }) => {
      const projectId = opts.project ?? die('No project ID (--project)');
      if (!opts.yes && !(await confirmDelete(`Re-enqueue all DEAD outbound messages for project ${projectId}? [y/N] `))) {
        console.log('Cancelled.');
        return;
      }
      const client = await rawClient(ctx);
      try {
        const res = (await client.post(
          `/api/v1/projects/${projectId}/email/messages/retry-dead`,
          {},
        )) as unknown as { retried?: number; messageIds?: string[]; skipped?: Array<{ messageId: string; attachments: number }> };
        console.log(`✓ Re-enqueued ${res.retried ?? 0} message(s).`);
        if (res.messageIds?.length) console.log(`  ids: ${res.messageIds.join(', ')}`);
        if (res.skipped?.length) {
          console.log(`  Skipped (carry outbound attachments — re-send by hand): ${res.skipped.map((s) => s.messageId).join(', ')}`);
        }
      } catch (e) {
        die(`Retry-dead failed: ${(e as Error).message}`);
      }
    });
}
