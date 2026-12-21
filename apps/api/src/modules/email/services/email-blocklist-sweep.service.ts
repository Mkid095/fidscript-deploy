import {
  Injectable,
  Logger,
  OnModuleInit,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as dns from 'dns';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';

const resolve4 = dns.promises.resolve4;

/**
 * Recurring blocklist / outbound-IP reputation sweep.
 *
 * The DNS-watch service keeps each domain's records correct; this one keeps
 * the platform's shared outbound IP off the blocklists. Every interval it
 * reverse-looks up each configured blocklist for the outbound IP(s), persists
 * a sample to EmailIpReputation (so the dashboard IP panel shows a trend, not
 * just "now"), and emits an event when an IP newly lands on a list.
 *
 * The DNSBL zones (zen.spamhaus.org and friends) are often unreachable
 * through a VPS's default resolver — Hetzner's 127.0.0.53 answers NXDOMAIN
 * for the bare zone, so a `resolve4` failure means "asked, no answer", not
 * "clean". When the system resolver errors, the sweep re-asks a public
 * resolver (1.1.1.1 / 8.8.8.8 by default) before it gives up. Only a
 * resolver failure on BOTH sides is recorded as "unknown", never "clean".
 *
 * Follows the EmailDnsWatchService pattern: a re-entrancy guard, a boot-time
 * first pass, and interval config.
 */
@Injectable()
export class EmailBlocklistSweepService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(EmailBlocklistSweepService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  // The lists the webmail health probe checks, minus the bare `zen` aggregate:
  // sbl.spamhaus.org is the enforced Spamhaus list; spamcop and viruslist both
  // answer reachable reversed-IP zones (zen answers "no information" 127.255.255.4
  // for shared mail IPs, which is a clean state with no signal).
  private static readonly DEFAULT_BLOCKLISTS = [
    'sbl.spamhaus.org',
    'bl.spamcop.net',
    'blacklist.viruslist.com',
  ];

  private fallbackResolver: dns.promises.Resolver | null = null;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private events: EventService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(
      this.config.get('EMAIL_BLOCKLIST_SWEEP_INTERVAL_MS', String(60 * 60 * 1000)),
    );
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      this.logger.warn('EMAIL_BLOCKLIST_SWEEP disabled (invalid interval)');
      return;
    }
    this.timer = setInterval(() => {
      void this.pass().catch((err) =>
        this.logger.error(`Blocklist sweep pass failed: ${(err as Error).message}`),
      );
    }, intervalMs);
    // One pass on boot so a fresh deploy has a current sample immediately.
    void this.pass().catch(() => undefined);
    this.logger.log(`Email blocklist sweep started (every ${Math.round(intervalMs / 60000)} min)`);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The outbound IPs to poll: EMAIL_OUTBOUND_IPS (comma-separated) or SERVER_IP. */
  private outboundIps(): string[] {
    const fromEnv = this.config.get<string>('EMAIL_OUTBOUND_IPS');
    if (fromEnv) return fromEnv.split(',').map((s) => s.trim()).filter(Boolean);
    const server = this.config.get<string>('SERVER_IP');
    return server ? [server] : [];
  }

  private blocklists(): string[] {
    const fromEnv = this.config.get<string>('EMAIL_BLOCKLISTS');
    if (fromEnv) return fromEnv.split(',').map((s) => s.trim()).filter(Boolean);
    return EmailBlocklistSweepService.DEFAULT_BLOCKLISTS;
  }

  async pass(): Promise<{ checked: number; listed: string[]; unknown: number }> {
    if (this.running) return { checked: 0, listed: [], unknown: -1 };
    this.running = true;
    const checked: string[] = [];
    const listed: string[] = [];
    let unknown = 0;
    try {
      const ips = this.outboundIps();
      if (ips.length === 0) {
        this.logger.debug('Blocklist sweep: no outbound IPs configured (SERVER_IP / EMAIL_OUTBOUND_IPS)');
        return { checked: 0, listed, unknown };
      }
      const lists = this.blocklists();
      this.ensureFallbackResolver();
      for (const ip of ips) {
        const rev = ip.split('.').reverse().join('.');
        for (const bl of lists) {
          let status: { listed: boolean; response?: string };
          try {
            const answers = await this.lookupA(`${rev}.${bl}`);
            status = this.interpretDnsblAnswer(answers);
          } catch (err: unknown) {
            const code = (err as NodeJS.ErrnoException).code;
            // ENOTFOUND is the DNS NXDOMAIN answer — authoritative "not
            // listed" on the lists that use plain NXDOMAIN for clean (the
            // fallback-resolver path only, so it came from 1.1.1.1/8.8.8.8).
            if (code === 'ENOTFOUND') {
              status = { listed: false, response: 'NXDOMAIN' };
            } else {
              unknown += 1;
              status = { listed: false, response: `lookup_error:${code ?? 'unknown'}` };
            }
          }

          const prev = await this.prisma.emailIpReputation.findFirst({
            where: { ipAddress: ip, blocklist: bl },
            orderBy: { checkedAt: 'desc' },
          });
          await this.prisma.emailIpReputation.create({
            data: { ipAddress: ip, blocklist: bl, listed: status.listed, response: status.response },
          });
          checked.push(`${ip} @ ${bl}`);
          if (status.listed && prev && !prev.listed) {
            listed.push(`${ip} newly listed on ${bl} (${status.response})`);
            await this.events.emit(
              'email.ip.blocklisted',
              this.eventsProject(),
              { ip, blocklist: bl, response: status.response },
              {},
            );
          }
        }
      }
    } finally {
      this.running = false;
    }
    if (listed.length) this.logger.warn(`Blocklist sweep: ${listed.join('; ')}`);
    return { checked: checked.length, listed, unknown };
  }

  /** IP reputation is platform-wide; scope the event to the platform project. */
  private eventsProject(): string {
    return this.config.get<string>('PLATFORM_PROJECT_ID') ?? '';
  }

  /**
   * The A record of a reversed-IP blocklist zone. Tries the system resolver
   * first; VPS default resolvers commonly cannot reach the DNSBL zones, so a
   * failure re-asks a public resolver before the sample is marked unknown.
   */
  private async lookupA(name: string): Promise<string[]> {
    try {
      return await resolve4(name);
    } catch {
      this.ensureFallbackResolver();
      if (!this.fallbackResolver) {
        throw new Error('DNS lookup failed and no fallback resolvers are configured');
      }
      // Bounded: a stuck resolver must not hold up the sweep.
      return Promise.race([
        this.fallbackResolver.resolve4(name),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('resolver timeout')), 8_000),
        ),
      ]);
    }
  }

  private ensureFallbackResolver(): void {
    if (this.fallbackResolver) return;
    const servers = (this.config.get<string>('EMAIL_BLOCKLIST_RESOLVERS') ?? '1.1.1.1,8.8.8.8')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (servers.length === 0) return;
    const resolver = new dns.promises.Resolver();
    resolver.setServers(servers);
    this.fallbackResolver = resolver;
  }

  /**
   * What a DNSBL answer means:
   *  - 127.0.0.x  → the IP IS listed; x > 4 encodes the reason category.
   *  - 127.255.255.x → NOT listed; x encodes why (Spamhaus convention:
   *      4 = no information about this IP (e.g. a server / NAT / anycast
   *      pool, which is exactly what a shared mail VPS IP is — 8.8.8.8,
   *      1.1.1.1 and 72.61.89.110 all answer 127.255.255.4),
   *      254 = the whole block is reserved, so it can never be listed).
   *    Treating 127.255.255.x as "listed" would flag every clean IP.
   */
  private interpretDnsblAnswer(answers: string[]): { listed: boolean; response?: string } {
    if (answers.length === 0) return { listed: false, response: 'NXDOMAIN' };
    const first = answers[0];
    const m = /^127\.(\d+)\.(\d+)\.(\d+)$/.exec(first);
    if (m) {
      const second = Number(m[1]);
      if (second === 0) return { listed: true, response: first };
      return {
        listed: false,
        response:
          first === '127.255.255.254'
            ? 'reserved-block-clean'
            : first === '127.255.255.4'
              ? 'no-listing-info'
              : `not-listed(${first})`,
      };
    }
    // Non-conforming answer: an A record outside 127.0.0.0/8 is a listing
    // response on the lists that use it (some open lists answer 10.x/20.x).
    return { listed: true, response: first };
  }
}
