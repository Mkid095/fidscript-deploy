/**
 * StalwartMtaHostnameService — pins the outbound SMTP EHLO hostname.
 *
 * By default Stalwart advertises the container/machine hostname in its outbound
 * EHLO. That hostname does not match the platform's reverse DNS (the outbound
 * IP's PTR is `mail.<PLATFORM_DOMAIN>`) nor any sender domain, so receivers
 * that check EHLO / PTR / forward-confirmed-PTR consistency treat the session
 * as a weak trust signal. This self-heal sets the "default" outbound
 * connection strategy's `ehloHostname` to a PTR-consistent host on every boot.
 *
 * The object that carries the EHLO override is `x:MtaConnectionStrategy`
 * (the "default" row). `x:MtaOutboundStrategy.connection` is only a
 * *selector* (an expression that picks a connection strategy), not the place
 * the value lives — writing `ehloHostname` there is a no-op.
 *
 * Field-scoped: reads the "default" connection strategy and writes back only
 * `ehloHostname`; timeouts and source IPs are preserved. Defensive: a missing
 * default strategy or Stalwart outage logs and retries on the next boot.
 *
 * The host is `STALWART_EHLO_HOSTNAME` when set, otherwise
 * `mail.<PLATFORM_DOMAIN>` (the PTR of the shared outbound IP).
 */
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StalwartJmapService } from './stalwart-core.service';

interface ConnectionStrategyRow {
  id?: string;
  name?: string;
  ehloHostname?: string | null;
}

@Injectable()
export class StalwartMtaHostnameService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StalwartMtaHostnameService.name);

  constructor(
    private readonly jmap: StalwartJmapService,
    private readonly config: ConfigService,
  ) {}

  private desiredEhlo(): string {
    return (
      this.config.get<string>('STALWART_EHLO_HOSTNAME') ||
      `mail.${this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com')}`
    );
  }

  async onApplicationBootstrap(): Promise<void> {
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        await this.ensure();
        return;
      } catch (err) {
        this.logger.warn(
          `Stalwart outbound hostname bootstrap attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (attempt < 4) await new Promise((r) => setTimeout(r, 10_000));
      }
    }
    this.logger.error(
      'Stalwart outbound EHLO hostname not yet set — retry on the next API restart',
    );
  }

  /** Find the "default" connection strategy, or the first one when unnamed. */
  private async defaultStrategy(): Promise<ConnectionStrategyRow | null> {
    const g = await this.jmap.jmapCall([
      ['x:MtaConnectionStrategy/get', { ids: null, properties: ['id', 'name'] }, 'o'],
    ]);
    const rows: ConnectionStrategyRow[] =
      (g.methodResponses.find((r) => r[0] === 'x:MtaConnectionStrategy/get')?.[1] as {
        list?: ConnectionStrategyRow[];
      })?.list ?? [];
    return rows.find((r) => r.name === 'default') ?? rows[0] ?? null;
  }

  async ensure(): Promise<void> {
    const desired = this.desiredEhlo();
    const target = await this.defaultStrategy();
    if (!target?.id) {
      this.logger.warn('Stalwart has no default outbound connection strategy yet — will retry');
      return;
    }

    const g = await this.jmap.jmapCall([
      ['x:MtaConnectionStrategy/get', { ids: [target.id], properties: ['ehloHostname'] }, 'o'],
    ]);
    const current = (
      g.methodResponses.find((r) => r[0] === 'x:MtaConnectionStrategy/get')?.[1] as {
        list?: ConnectionStrategyRow[];
      }
    )?.list?.[0];
    if (current?.ehloHostname === desired) {
      this.logger.log('Stalwart outbound EHLO hostname already set');
      return;
    }

    await this.jmap.jmapCall([
      [
        'x:MtaConnectionStrategy/set',
        { update: { [target.id]: { ehloHostname: desired } } },
        'u',
      ],
    ]);

    // Apply without a restart; surface (do not throw on) a validation error.
    const reload = await this.jmap.jmapCall([
      ['x:Action/set', { create: { new1: { '@type': 'ReloadSettings' } } }, 'r'],
    ]);
    const fail = (
      reload.methodResponses.find((r) => r[0] === 'x:Action/set')?.[1] as {
        notCreated?: Record<string, { validationErrors?: unknown }>;
      }
    )?.notCreated?.new1;
    if (fail) {
      this.logger.error(
        `Stalwart outbound hostname stored but reload validation failed: ${JSON.stringify(
          fail.validationErrors ?? fail,
        ).slice(0, 400)}`,
      );
    } else {
      this.logger.log(`Stalwart outbound EHLO hostname set to ${desired}`);
    }
  }
}
