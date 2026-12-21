/**
 * StalwartMtaSetupService — bootstraps the MTA submission policy.
 *
 * Stalwart's MtaStageAuth singleton requires, by default, that the
 * authenticated user matches the envelope sender (mustMatchSender=true).
 * The platform submits all project mail — including the `test@<domain>`
 * verification mail — as a single admin submission account, so the default
 * rejects every customer domain with:
 *
 *   501 5.5.4 You are not allowed to send from this address.
 *
 * The bootstrap rewrites mustMatchSender to an expression that relaxes the
 * check ONLY for the domains the platform manages (domains registered in the
 * Stalwart directory) and keeps the strict rule for everything else. Then it
 * reloads settings so the live MTA picks the change up without a restart.
 *
 * Idempotent: reads the current value, writes only when it differs, and
 * self-heals a fresh or reset Stalwart on the next API boot.
 *
 * Also sanitizes SpamDnsblServer tag expressions that this build's compiler
 * rejects (bit_and/bit_or/bit_xor), because a broken expression blocks the
 * ReloadSettings action and the MTA config change would not take effect.
 */
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { StalwartJmapService } from './stalwart-core.service';

const normalize = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? {}));

@Injectable()
export class StalwartMtaSetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StalwartMtaSetupService.name);

  /**
   * The desired expression: if the sender's domain is a domain Stalwart
   * already knows (one the platform registered), no sender-match required;
   * otherwise keep the default strict rule.
   */
  private static readonly desiredMustMatchSender = {
    match: { '0': { if: 'is_local_domain(sender_domain)', then: 'false' } },
    else: 'true',
  };

  constructor(private readonly jmap: StalwartJmapService) {}

  async onApplicationBootstrap() {
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        await this.ensure();
        return;
      } catch (err) {
        this.logger.warn(
          `Stalwart MTA bootstrap attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (attempt < 4) await new Promise((r) => setTimeout(r, 10_000));
      }
    }
    this.logger.error(
      'Stalwart MTA bootstrap: submission policy not yet in effect — retry on the next API restart',
    );
  }

  async ensure(): Promise<void> {
    // A broken tag expression anywhere in the config blocks the reload, so
    // fix those first.
    await this.sanitizeSpamDnsblTags();

    const res = await this.jmap.jmapCall([
      ['x:MtaStageAuth/get', { ids: ['singleton'], properties: ['mustMatchSender'] }, 'g'],
    ]);
    const current = (
      res.methodResponses.find((r) => r[0] === 'x:MtaStageAuth/get')?.[1] as {
        list?: Array<{ mustMatchSender?: unknown }>;
      }
    )?.list?.[0]?.mustMatchSender;

    if (
      JSON.stringify(normalize(current)) ===
      JSON.stringify(normalize(StalwartMtaSetupService.desiredMustMatchSender))
    ) {
      this.logger.log('Stalwart submission policy already in the desired state');
      return;
    }

    await this.jmap.jmapCall([
      [
        'x:MtaStageAuth/set',
        {
          update: {
            singleton: {
              mustMatchSender: StalwartMtaSetupService.desiredMustMatchSender,
            },
          },
        },
        'u',
      ],
    ]);

    // Apply without a restart. A validation error on the reload does not
    // throw — the set succeeded, the settings just were not re-applied;
    // surface it instead.
    const reload = await this.jmap.jmapCall([
      ['x:Action/set', { create: { new1: { '@type': 'ReloadSettings' } } }, 'r'],
    ]);
    const reloadRes = reload.methodResponses.find((r) => r[0] === 'x:Action/set')?.[1] as {
      notCreated?: Record<string, { type?: string; validationErrors?: Array<{ property: string; value: string }> }>;
    };
    const fail = reloadRes?.notCreated?.new1;
    if (fail) {
      this.logger.error(
        `Stalwart ReloadSettings validation failed — the MTA change is stored but not yet active: ${JSON.stringify(
          fail.validationErrors ?? fail,
        )}`,
      );
    } else {
      this.logger.log('Stalwart submission policy applied and settings reloaded');
    }
  }

  /**
   * Rewrite SpamDnsblServer tag expressions that use bitwise functions the
   * this build's expression compiler does not accept (bit_and, bit_or,
   * bit_xor). Only the broken conditions are dropped; the lookup that still
   * matters (the DNSBL hit itself) is kept.
   */
  private async sanitizeSpamDnsblTags(): Promise<void> {
    const q = await this.jmap.jmapCall([
      ['x:SpamDnsblServer/query', { accountId: 'singleton' }, 'q'],
    ]);
    const ids = (
      q.methodResponses.find((r) => r[0] === 'x:SpamDnsblServer/query')?.[1] as { ids?: string[] }
    )?.ids ?? [];
    if (ids.length === 0) return;

    const g = await this.jmap.jmapCall([
      ['x:SpamDnsblServer/get', { accountId: 'singleton', ids, properties: ['tag'] }, 'g'],
    ]);
    const list = (
      g.methodResponses.find((r) => r[0] === 'x:SpamDnsblServer/get')?.[1] as {
        list?: Array<{ id: string; tag?: { match?: Record<string, { if?: string; then?: string }>; else?: string } }>;
      }
    )?.list ?? [];

    const updates: Record<string, { tag: unknown }> = {};
    for (const s of list) {
      const tagStr = JSON.stringify(s.tag ?? {});
      if (!/\bbit_(and|or|xor)\(/.test(tagStr)) continue;
      const cleaned: { match: Record<string, { if?: string; then?: string }>; else: string } = {
        match: {},
        else: s.tag?.else ?? 'false',
      };
      for (const [k, v] of Object.entries(s.tag?.match ?? {})) {
        if (!/\bbit_(and|or|xor)\(/.test(String(v.if ?? ''))) cleaned.match[k] = v;
      }
      updates[s.id] = { tag: cleaned };
    }
    if (Object.keys(updates).length > 0) {
      await this.jmap.jmapCall([
        ['x:SpamDnsblServer/set', { update: updates }, 's'],
      ]);
      this.logger.log(
        `Stalwart spam DNSBL tag expressions sanitized for ${Object.keys(updates).length} server(s)`,
      );
    }
  }
}
