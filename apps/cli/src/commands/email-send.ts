/**
 * CLI email — write commands (send, send-template).
 * Extracted from email.ts to keep each module under the ANPAS 150-line limit.
 */
import { Command } from 'commander';
import { readFileSync } from 'fs';
import { CliContext, die, loadSdk } from './email-helpers';

export type { CliContext };

interface SendOptions {
  to?: string;
  from?: string;
  subject?: string;
  text?: string;
  html?: string;
  replyTo?: string;
  project?: string;
  vars?: string;
  attach?: string[];
}

/**
 * `--attach <file>[:contentId]` — a file on disk, read and base64'd here,
 * which is what the send API takes. The optional `:contentId` marks it
 * inline: the body references it as `cid:<contentId>`. A file that is not
 * there stops the command, not the send.
 */
function readAttachments(
  opts: SendOptions,
): Array<{ filename: string; content: string; contentEncoding: 'base64'; contentType?: string; contentId?: string }> {
  const out: Array<{ filename: string; content: string; contentEncoding: 'base64'; contentType?: string; contentId?: string }> = [];
  for (const spec of opts.attach ?? []) {
    const [path, contentId] = spec.split(':');
    let data: Buffer;
    try {
      data = readFileSync(path);
    } catch {
      die(`Cannot read attachment ${path}`);
    }
    const contentType =
      path.endsWith('.pdf') ? 'application/pdf'
      : path.endsWith('.png') ? 'image/png'
      : path.endsWith('.jpg') || path.endsWith('.jpeg') ? 'image/jpeg'
      : path.endsWith('.txt') ? 'text/plain'
      : path.endsWith('.csv') ? 'text/csv'
      : path.endsWith('.json') ? 'application/json'
      : undefined;
    out.push({
      filename: path.split('/').pop() ?? path,
      content: data.toString('base64'),
      contentEncoding: 'base64',
      ...(contentType ? { contentType } : {}),
      ...(contentId ? { contentId } : {}),
    });
  }
  return out;
}

export function addEmailSendCommands(emailCmd: Command, ctx: CliContext): void {
  emailCmd
    .command('send')
    .description('Send a transactional email')
    .requiredOption('-t, --to <email>', 'Recipient address')
    .requiredOption('-s, --subject <subject>', 'Subject line')
    .option('--from <email>', 'Sender address')
    .option('--text <body>', 'Plain text body')
    .option('--html <body>', 'HTML body')
    .option('--reply-to <email>', 'Reply-To address')
    .option('--attach <file[:contentId]...>', 'A file to send with it, repeatable; the contentId marks it inline (cid:)')
    .option('-p, --project <id>', 'Project ID')
    .action(async (opts: SendOptions) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      try {
        const result = await sdk.email.send(projectId, {
          to: opts.to ?? '',
          from: opts.from,
          subject: opts.subject ?? '',
          text: opts.text,
          html: opts.html,
          replyTo: opts.replyTo,
          ...(opts.attach?.length ? { attachments: readAttachments(opts) } : {}),
        });
        const withFiles = opts.attach?.length ? ` (+${opts.attach.length} attachment${opts.attach.length === 1 ? '' : 's'})` : '';
        console.log(`✓ Email queued: ${result.messageId} → ${opts.to}${withFiles} (status: ${result.status})`);
      } catch (e) { die(`Send failed: ${(e as Error).message}`); }
    });

  emailCmd
    .command('send-template <templateId>')
    .description('Send a templated email')
    .requiredOption('-t, --to <email>', 'Recipient address')
    .option('-v, --vars <json>', 'Template variables as JSON', '{}')
    .option('--from <email>', 'Override sender address')
    .option('-p, --project <id>', 'Project ID')
    .action(async (templateId: string, opts: SendOptions) => {
      const sdk = await loadSdk(ctx);
      const projectId = opts.project ?? die('No project ID (--project)');
      let variables: Record<string, string>;
      try { variables = JSON.parse(opts.vars ?? '{}'); }
      catch { die('--vars must be valid JSON, e.g. \'{"name":"John"}\''); }
      try {
        const result = await sdk.email.sendTemplated(projectId, templateId, {
          to: opts.to ?? '',
          from: opts.from,
          variables,
        });
        console.log(`✓ Templated email sent: ${result.messageId} → ${opts.to}`);
      } catch (e) { die(`Send failed: ${(e as Error).message}`); }
    });
}