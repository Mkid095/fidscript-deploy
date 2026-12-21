import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { CreateEmailApiKeyDto } from '@/modules/email/dto/create-email-api-key.dto';
import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';

const BCRYPT_ROUNDS = 12;

@Injectable()
export class EmailApiKeyService {
  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private cryptoService: CryptoService,
  ) {}

  async createEmailApiKey(projectId: string, dto: CreateEmailApiKeyDto) {
    const rawKey = `ek_${crypto.randomBytes(24).toString('hex')}`;
    const keyHash = await bcrypt.hash(rawKey, BCRYPT_ROUNDS);

    const scopes = dto.scopes?.length ? dto.scopes : ['email.send'];

    const apiKey = await this.prisma.emailApiKey.create({
      data: { projectId, name: dto.name, keyHash, scopes },
    });

    await this.eventService.emit('email.api_key_created', projectId, {
      apiKeyId: apiKey.id,
      name: dto.name,
    }, {});

    return {
      id: apiKey.id,
      name: apiKey.name,
      key: rawKey,
      scopes,
      dailyLimit: dto.dailyLimit ?? 1000,
      monthlyLimit: dto.monthlyLimit ?? 30000,
      createdAt: apiKey.createdAt,
    };
  }

  async listEmailApiKeys(projectId: string) {
    return this.prisma.emailApiKey.findMany({
      where: { projectId },
      select: { id: true, name: true, scopes: true, lastUsedAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * The guard's entry point: does this raw key belong to this platform's
   * email keys, and if so, which project does it speak for?
   *
   * A key's plaintext is never stored — only its bcrypt hash — so
   * validation is a compare against every active row. The set is small
   * (a handful per project), and this runs once per request that carries
   * an `ek_` header, not per email. A match also touches the row's
   * last-used stamp, the same bookkeeping the console reads.
   */
  async validateEmailApiKey(rawKey: string) {
    const keys = await this.prisma.emailApiKey.findMany();
    for (const key of keys) {
      const ok = await bcrypt.compare(rawKey, key.keyHash);
      if (!ok) continue;
      await this.prisma.emailApiKey.update({
        where: { id: key.id },
        data: { lastUsedAt: new Date() },
      });
      return {
        apiKeyId: key.id,
        projectId: key.projectId,
        name: key.name,
        scopes: key.scopes,
      };
    }
    return null;
  }

  async deleteEmailApiKey(projectId: string, apiKeyId: string) {
    const apiKey = await this.prisma.emailApiKey.findFirst({
      where: { id: apiKeyId, projectId },
    });
    if (!apiKey) throw new NotFoundException('API key not found');

    await this.prisma.emailApiKey.delete({ where: { id: apiKeyId } });

    await this.eventService.emit('email.api_key_deleted', projectId, { apiKeyId }, {});

    return { deleted: true };
  }

  /**
   * The project's default sending key: minted once by the auto-integration
   * when a project links its domain, and kept forever. Unlike the show-once
   * keys a person creates, the default key's plaintext is stored encrypted
   * (under the platform ENCRYPTION_KEY) so the setup/install system can
   * hand the project its working key back later — it is not a secret to be
   * hunted for.
   *
   * Idempotent: a project that already has a default key gets the same row,
   * never a second one.
   */
  async ensureDefaultKey(projectId: string): Promise<{ apiKeyId: string; name: string; scopes: string[] }> {
    const existing = await this.prisma.emailApiKey.findFirst({
      where: { projectId, isDefault: true },
      select: { id: true, name: true, scopes: true },
    });
    if (existing) {
      return { apiKeyId: existing.id, name: existing.name, scopes: existing.scopes };
    }

    const rawKey = `ek_${crypto.randomBytes(24).toString('hex')}`;
    const keyHash = await bcrypt.hash(rawKey, BCRYPT_ROUNDS);

    const apiKey = await this.prisma.emailApiKey.create({
      data: {
        projectId,
        name: 'Platform default',
        keyHash,
        scopes: ['email.send'],
        isDefault: true,
        keyCipher: this.cryptoService.encrypt(rawKey),
      },
    });

    await this.eventService.emit('email.default_key_minted', projectId, {
      apiKeyId: apiKey.id,
    }, {});

    return { apiKeyId: apiKey.id, name: apiKey.name, scopes: apiKey.scopes };
  }

  /**
   * The default key's plaintext, decrypted on demand — the seam the install
   * /setup system reads. `null` when the project has no default key yet
   * (its domain is not linked), so the caller falls back to the company
   * sender.
   */
  async getDefaultKey(projectId: string): Promise<{ key: string; scopes: string[] } | null> {
    const row = await this.prisma.emailApiKey.findFirst({
      where: { projectId, isDefault: true },
      select: { keyCipher: true, scopes: true },
    });
    if (!row?.keyCipher) return null;
    return { key: this.cryptoService.decrypt(row.keyCipher), scopes: row.scopes };
  }
}
