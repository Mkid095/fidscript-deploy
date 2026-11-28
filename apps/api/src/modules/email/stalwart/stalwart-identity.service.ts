import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { StalwartJmapService } from '@/modules/email/stalwart/stalwart-core.service';

/**
 * Stalwart sender identity (JmapIdentity) management.
 * Identities are per-account — associated with the Stalwart account id.
 *
 * The method names are the standard JMAP forms (`Identity/set`,
 * `Identity/get`); the earlier `jmapIdentity*` names exist on no Stalwart
 * build, so every call silently 404'd. Callers treat these as best-effort
 * (a failed identity never blocks the mailbox), so a stale shape degrades
 * gracefully.
 */
@Injectable()
export class StalwartIdentityService {
  constructor(private stalwart: StalwartJmapService) {}

  async createIdentity(
    stalwartAccountId: string,
    email: string,
    name?: string,
  ): Promise<{ id: string; name?: string }> {
    const res = await this.stalwart.jmapCall([
      [
        'Identity/set',
        {
          accountId: stalwartAccountId,
          create: {
            i1: {
              email,
              name: name ?? email.split('@')[0],
              ...(name ? { realName: name } : {}),
              ccb: null,
            },
          },
        },
      ],
    ]);

    const data = res.methodResponses[0][1] as { created?: Record<string, { id: string }> };
    const idData = data?.created?.i1;
    if (!idData) throw new InternalServerErrorException('Stalwart did not return identity id');
    return { id: idData.id, name };
  }

  async deleteIdentity(stalwartAccountId: string, identityId: string): Promise<void> {
    await this.stalwart.jmapCall([
      ['Identity/set', { accountId: stalwartAccountId, destroy: [identityId] }],
    ]);
  }

  async listIdentities(
    stalwartAccountId: string,
  ): Promise<Array<{ id: string; email: string; realName?: string }>> {
    const res = await this.stalwart.jmapCall([
      ['Identity/get', { accountId: stalwartAccountId, ids: null }],
    ]);
    const data = res.methodResponses[0][1] as {
      list?: Array<{ id: string; email: string; name?: string; realName?: string }>;
    };
    return (data?.list ?? []).map((i) => ({
      id: i.id,
      email: i.email,
      realName: i.realName ?? i.name,
    }));
  }
}
