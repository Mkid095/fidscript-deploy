import type { EmailAlias } from '@/lib/api/email';

/**
 * Read an alias's forwarding destinations as plain strings, for display.
 *
 * A mailbox target names its address (resolved by `mailboxAddressOf`), an
 * external one its own address, a webhook its URL. Nothing is invented: a
 * target with no readable value is dropped, and an alias with none shows
 * "—".
 */
export function aliasDestinations(
  alias: EmailAlias,
  mailboxAddressOf?: (id: string) => string | undefined,
): string[] {
  return (alias.targets ?? [])
    .map((target) => {
      if (target.type === 'mailbox' && target.mailboxId) {
        return mailboxAddressOf?.(target.mailboxId) ?? 'a mailbox';
      }
      if (target.type === 'external') return target.address ?? '';
      if (target.type === 'webhook') return target.url ?? '';
      return '';
    })
    .filter((value) => value !== '');
}
