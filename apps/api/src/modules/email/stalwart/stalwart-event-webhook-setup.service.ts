/**
 * StalwartEventWebhookSetupService — registers the platform's own webhook
 * receiver with Stalwart (idempotent self-heal on API boot).
 *
 * Without this, Stalwart has no webhook to POST its telemetry events to —
 * delivery statuses (DSN) and abuse/FBL reports arrive nowhere, and the
 * bounce/complaint pipeline (BounceHandlerService) stays cold.
 *
 * Registration shape (this build of Stalwart):
 *   - url: the API's internal address, `…/api/v1/email/events/stalwart`
 *   - auth: a static header carrying the shared STALWART_WEBHOOK_SECRET
 *     (`x-stalwart-webhook`). The WebHook object on this build accepts no
 *     HMAC `signatureKey` (only `{@type:"None"}`) and no event filter, so
 *     every enabled event is POSTed to the receiver, which dispatches only
 *     the types it knows and ignores the rest. The token check keeps the
 *     endpoint closed to anyone else on the network.
 */
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import { StalwartJmapService } from './stalwart-core.service';

@Injectable()
export class StalwartEventWebhookSetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StalwartEventWebhookSetupService.name);

  constructor(
    private readonly jmap: StalwartJmapService,
    private readonly config: ConfigService,
  ) {}

  private webhookUrl(): string | null {
    const base =
      this.config.get<string>('STALWART_WEBHOOK_API_URL') ||
      this.config.get<string>('API_INTERNAL_URL') ||
      'http://fidscript_api:3001';
    return `${base.replace(/\/+$/, '')}/api/v1/email/events/stalwart`;
  }

  private secret(): string {
    const fromEnv = this.config.get<string>('STALWART_WEBHOOK_SECRET', '');
    if (fromEnv) return fromEnv.trim();
    const file = this.config.get<string>(
      'STALWART_WEBHOOK_SECRET_FILE',
      '/run/secrets/stalwart_webhook_secret',
    );
    try {
      if (!fs.existsSync(file)) return '';
      return fs.readFileSync(file, 'utf8').trim();
    } catch {
      return '';
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        await this.ensure();
        return;
      } catch (err) {
        this.logger.warn(
          `Stalwart event-webhook bootstrap attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (attempt < 4) await new Promise((r) => setTimeout(r, 10_000));
      }
    }
    this.logger.error('Stalwart event webhook not yet registered — retry on the next API restart');
  }

  async ensure(): Promise<void> {
    const url = this.webhookUrl();
    if (!url) return;
    const secret = this.secret();
    if (!secret) {
      this.logger.warn('STALWART_WEBHOOK_SECRET missing — the webhook receiver would be unsigned; not registering');
      return;
    }

    const g = await this.jmap.jmapCall([
      [
        'x:WebHook/get',
        { ids: null, properties: ['url', 'enable', 'httpHeaders'] },
        'w',
      ],
    ]);
    const rows: Array<{ id: string; url?: string; enable?: boolean; httpHeaders?: Record<string, string> }> =
      (
        g.methodResponses.find((r) => r[0] === 'x:WebHook/get')?.[1] as {
          list?: Array<{ id: string; url?: string; enable?: boolean; httpHeaders?: Record<string, string> }>;
        }
      )?.list ?? [];

    const ours = rows.find((r) => r.url === url);
    if (ours) {
      if (ours.enable === false || ours.httpHeaders?.['x-stalwart-webhook'] !== secret) {
        await this.jmap.jmapCall([
          [
            'x:WebHook/set',
            {
              update: {
                [ours.id]: {
                  enable: true,
                  httpHeaders: { 'x-stalwart-webhook': secret },
                },
              },
            },
            'u',
          ],
        ]);
        this.logger.log(`Stalwart event webhook ${url} refreshed (token + enable)`);
      } else {
        this.logger.log('Stalwart event webhook already registered');
      }
      return;
    }

    await this.jmap.jmapCall([
      [
        'x:WebHook/set',
        {
          create: {
            fidscript: {
              enable: true,
              url,
              httpHeaders: { 'x-stalwart-webhook': secret },
            },
          },
        },
        'c',
      ],
    ]);
    this.logger.log(`Stalwart event webhook registered: ${url}`);
  }
}
