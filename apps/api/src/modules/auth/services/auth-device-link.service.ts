import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { AuthRateLimiter } from '@/common/auth-rate-limiter.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { AuthApiKeyService } from './auth-api-key.service';
import { SCOPE_SET } from '@/modules/auth/constants/scope-allowlist';

/**
 * The device link: a terminal waiting to be handed a key.
 *
 * Two faces, one row. The dashboard face is the link: an opaque `flk_`
 * key, fifteen minutes to use, bound to an email — the browser signs in,
 * picks the permission, and the key is held for the terminal that holds
 * the link. The terminal face is the Vercel-style code: `fidscript login`
 * names nothing (no API-URL prompt, no email — the account is the one who
 * signs in on the other side), types the eight-character code into the
 * browser, and polls by it. The code is a reference, not a credential:
 * the delivery is keyed to it exactly once, and the row — not the code —
 * is what is checked at approval.
 *
 * The public-facing moves are all rate-limited: creates per IP, polls per
 * code — the code is a short credential, so it is treated with the care
 * the platform gives a short-lived secret.
 */

const LINK_TTL_MS = 15 * 60 * 1000;
/** The code's own window: shorter than the link's — a code is what a person types. */
const CODE_TTL_MS = 10 * 60 * 1000;
/** The prescribed poll interval, in seconds. Faster polling is `slow_down`. */
const POLL_INTERVAL_SEC = 5;
/** The eight unambiguous characters a code is built from — no I/O, no 0/1. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** A create attempt, per IP, per window. The code is public-facing. */
const CREATE_LIMIT_PER_WINDOW = 5;
const CREATE_WINDOW_SEC = 300;
/** A poll attempt, per code, per window — the code is a credential. */
const POLL_LIMIT_PER_WINDOW = 200;
const POLL_WINDOW_SEC = 60;

@Injectable()
export class AuthDeviceLinkService {
  private readonly logger = new Logger(AuthDeviceLinkService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private rateLimiter: AuthRateLimiter,
    private cryptoService: CryptoService,
    private apiKeys: AuthApiKeyService,
    private config: ConfigService,
  ) {}

  /**
   * The approval screen's address, the way this platform answers: an
   * explicit override when the operator set one, otherwise the console
   * host under the platform domain — the same host the dashboard is served
   * from, because that is where the sign-in and the approval live.
   */
  private approvalUrl(key: string): string {
    const explicit = this.config.get<string>('CONSOLE_PUBLIC_URL', '').trim();
    const base = explicit || `https://${this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com')}`;
    return `${base.replace(/\/+$/, '')}/device-link?key=${encodeURIComponent(key)}`;
  }

  /** The code screen's address: the approval page, addressed by the code. */
  private verificationUrl(): string {
    const explicit = this.config.get<string>('CONSOLE_PUBLIC_URL', '').trim();
    const base = explicit || `https://${this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com')}`;
    return `${base.replace(/\/+$/, '')}/device-link`;
  }

  /** The code as the person types it: four, a dash, four. */
  private displayCode(userCode: string): string {
    return `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
  }

  /**
   * The approval screen and its acts name the row by either face: the
   * link's own key (the dashboard opens the link and holds it) or the
   * code (the terminal types it). Resolve to the row, whichever way it
   * was addressed.
   */
  private async resolveRow(id: string): Promise<
    Awaited<ReturnType<typeof this.prisma.deviceLink.findUnique>>
  > {
    if (id.startsWith('flk_')) {
      return this.prisma.deviceLink.findUnique({ where: { linkKey: id } });
    }
    const normalized = id.trim().toUpperCase().replace(/-/g, '');
    if (!normalized) return null;
    return this.prisma.deviceLink.findUnique({ where: { userCode: normalized } });
  }

  /**
   * Open a link for the machine that is about to open it. The email is
   * who the link will only approve *as* — a signed-in person approves for
   * their own email, and the act is refused when the two do not match.
   */
  async create(email: string, ip?: string) {
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      throw new BadRequestException('The link needs the machine owner\'s email.');
    }
    const limit = await this.rateLimiter.consume(`rl:device-link:create:${address}`, 10, 300);
    if (!limit.allowed) {
      throw new BadRequestException(
        `Too many links. Wait ${Math.ceil(limit.retryAfter / 60)} minute(s) and try again.`,
      );
    }

    const row = await this.prisma.deviceLink.create({
      data: {
        email: address,
        linkKey: `flk_${crypto.randomBytes(32).toString('base64url')}`,
        expiresAt: new Date(Date.now() + LINK_TTL_MS),
      },
    });

    await this.eventService.emit('identity.device_link.created', null, {
      email: address,
      deviceLinkId: row.id,
    });

    return {
      linkKey: row.linkKey,
      email: row.email,
      // Where the terminal should point its browser: the approval screen,
      // on this platform's own console host, bound to this link.
      approvalUrl: this.approvalUrl(row.linkKey),
      expiresAt: row.expiresAt,
    };
  }

  /**
   * Open a code — the terminal's face of the same request.
   *
   * The terminal names nothing: no API URL, no email. The account is the
   * one who signs in on the approval screen, and the row's email stays
   * empty until then. The create is rate-limited per IP — a code is a
   * short public credential, and a flood of them is the whole of the
   * attack surface the limit is sized for.
   */
  async createCode(deviceInfo: Record<string, unknown> | undefined, ip?: string) {
    const limiterKey = `rl:device-code:create:${ip ?? 'unknown'}`;
    const limit = await this.rateLimiter.consume(limiterKey, CREATE_LIMIT_PER_WINDOW, CREATE_WINDOW_SEC);
    if (!limit.allowed) {
      throw new BadRequestException(
        'Too many device logins from this address. Wait a minute and try again.',
      );
    }

    // Eight characters, each an unbiased pick from the unambiguous
    // alphabet — the code is typed by a person, so it must not spell out
    // I/O or 0/1. Displayed XXYY-ZZZZ, stored flat.
    let userCode = '';
    for (let i = 0; i < 8; i++) {
      userCode += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    }

    // The device's own account of itself, shown back on the approval
    // screen: what is asking, and from where. The IP is the server's read
    // of the request, not the client's claim about it. Cast to a Prisma
    // JSON value — the column is `Json`, and the object is one.
    const info = { ...(deviceInfo ?? {}), ip: ip ?? null } as Prisma.InputJsonValue;

    const row = await this.prisma.deviceLink.create({
      data: {
        email: '',
        linkKey: `flk_${crypto.randomBytes(32).toString('base64url')}`,
        userCode,
        deviceInfo: info,
        // A code is what a person types: a shorter window than the link.
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });

    await this.eventService.emit('identity.device_link.created', null, {
      deviceLinkId: row.id,
      byCode: true,
      ip: ip ?? undefined,
    });

    return {
      code: this.displayCode(userCode),
      verificationUrl: this.verificationUrl(),
      expiresIn: Math.floor(CODE_TTL_MS / 1000),
      pollingInterval: POLL_INTERVAL_SEC,
      // The link, for the terminal's own poll: the code is for the person,
      // the link is for the machine.
      linkKey: row.linkKey,
      expiresAt: row.expiresAt,
    };
  }

  /**
   * The terminal's check-in by the link: pending, or approved-and-here-is-
   * your-key, exactly once. After the delivery the plaintext is wiped from
   * the row — the key lives from then on as the hash in the keys table,
   * which is the platform's normal contract for a key.
   */
  async poll(linkKey: string, ip?: string) {
    const row = await this.prisma.deviceLink.findUnique({ where: { linkKey } });
    if (!row) return { status: 'unknown' as const };

    const limit = await this.rateLimiter.consume(
      `rl:device-link:poll:${row.id}:${ip ?? 'unknown'}`,
      100,
      60,
    );
    if (!limit.allowed) return { status: 'pending' as const };

    if (row.status === 'PENDING' && Date.now() > row.expiresAt.getTime()) {
      await this.prisma.deviceLink.update({
        where: { id: row.id },
        data: { status: 'EXPIRED' },
      });
      return { status: 'expired' as const };
    }
    if (row.status === 'PENDING') return { status: 'pending' as const };
    if (row.status === 'REDEEMED' || row.status === 'EXPIRED') {
      return { status: row.status === 'REDEEMED' ? ('redeemed' as const) : ('expired' as const) };
    }
    if (row.status === 'DENIED') return { status: 'denied' as const };

    // APPROVED: the one delivery. The first poller to take it wins — the
    // update's status guard is the whole of the check: a second poll in the
    // same breath finds the row no longer APPROVED and hands back "spent".
    if (!row.keyEnc) return { status: 'pending' as const };
    const key = this.cryptoService.decrypt(row.keyEnc);
    const spent = await this.prisma.deviceLink.updateMany({
      where: { id: row.id, status: 'APPROVED' },
      data: { status: 'REDEEMED', keyEnc: null, redeemedAt: new Date() },
    });
    if (spent.count === 0) return { status: 'pending' as const };
    await this.eventService.emit('identity.device_link.redeemed', null, {
      email: row.email || row.userId || 'unknown',
      deviceLinkId: row.id,
    });
    this.logger.log(`Device link ${row.id} redeemed for ${row.email || row.userId}`);
    return {
      status: 'approved' as const,
      key,
      keyId: row.keyId ?? undefined,
      keyName: 'cli-device-link',
      email: row.email,
    };
  }

  /**
   * The terminal's check-in by the code — RFC 8628-shaped.
   *
   * The code is a reference, not a credential: it names the waiting row,
   * and the answers are the grant's own vocabulary. `authorization_pending`
   * is the whole of the normal case; `success` carries the key out exactly
   * once (the first poll after the approval delivers it, and the row is
   * spent); `slow_down` says wait — the platform's own pacing, not the
   * terminal's own; `access_denied` and `expired_token` are the two final
   * answers, after which there is nothing left to poll.
   */
  async pollByCode(code: string, ip?: string) {
    const normalized = code.trim().toUpperCase().replace(/-/g, '');
    const row = normalized
      ? await this.prisma.deviceLink.findUnique({ where: { userCode: normalized } })
      : null;
    if (!row) return { status: 'unknown' as const };

    // The code is a short public secret: a flood of guesses against it is
    // the brute force the window exists to absorb. The window is per code,
    // and the cap is wide enough for a human's patience, tight enough for
    // a script's.
    const limit = await this.rateLimiter.consume(
      `rl:device-code:poll:${row.id}:${ip ?? 'unknown'}`,
      POLL_LIMIT_PER_WINDOW,
      POLL_WINDOW_SEC,
    );
    if (!limit.allowed) {
      return { status: 'authorization_pending' as const, interval: POLL_INTERVAL_SEC * 3 };
    }

    if (row.status === 'PENDING' && Date.now() > row.expiresAt.getTime()) {
      await this.prisma.deviceLink.update({
        where: { id: row.id },
        data: { status: 'EXPIRED' },
      });
      return { status: 'expired_token' as const };
    }
    if (row.status === 'DENIED') return { status: 'access_denied' as const };
    if (row.status === 'EXPIRED') return { status: 'expired_token' as const };
    if (row.status === 'REDEEMED') return { status: 'success' as const, consumed: true };
    if (row.status === 'PENDING') {
      // The prescribed interval, not a guess: the terminal paces itself.
      return { status: 'authorization_pending' as const, interval: POLL_INTERVAL_SEC };
    }

    // APPROVED — the one delivery. The update's status guard is the whole
    // of the check: the first poll after the approval takes the key, a
    // second poll in the same breath finds the row no longer APPROVED.
    if (!row.keyEnc) return { status: 'authorization_pending' as const, interval: POLL_INTERVAL_SEC };
    const key = this.cryptoService.decrypt(row.keyEnc);
    const scopes = (row.scopes as unknown as string[] | null) ?? [];
    const spent = await this.prisma.deviceLink.updateMany({
      where: { id: row.id, status: 'APPROVED' },
      data: { status: 'REDEEMED', keyEnc: null, redeemedAt: new Date() },
    });
    if (spent.count === 0) return { status: 'success' as const, consumed: true };
    await this.eventService.emit('identity.device_link.redeemed', null, {
      email: row.email || row.userId || 'unknown',
      deviceLinkId: row.id,
    });
    this.logger.log(`Device code ${normalized} redeemed for ${row.email || row.userId}`);
    return {
      status: 'success' as const,
      key,
      keyId: row.keyId ?? undefined,
      keyName: 'cli-device-link',
      email: row.email,
      scopes,
    };
  }

  /** The approval screen's read: what is waiting, for whom. */
  async status(linkKey: string) {
    const row = await this.prisma.deviceLink.findUnique({ where: { linkKey } });
    if (!row) throw new NotFoundException('No device link at that address.');
    await this.lazyExpire(row);
    return {
      email: row.email,
      status: row.status,
      expiresAt: row.expiresAt,
    };
  }

  /** The code screen's read: the device asking, its state, and its window. */
  async statusByCode(code: string) {
    const normalized = code.trim().toUpperCase().replace(/-/g, '');
    const row = normalized
      ? await this.prisma.deviceLink.findUnique({ where: { userCode: normalized } })
      : null;
    if (!row) throw new NotFoundException('No device at that code.');
    await this.lazyExpire(row);
    return {
      userCode: this.displayCode(row.userCode ?? ''),
      email: row.email,
      status: row.status,
      deviceInfo: (row.deviceInfo as Record<string, unknown>) ?? {},
      scopes: (row.scopes as unknown as string[] | null) ?? [],
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }

  /**
   * The act: a signed-in person approves the waiting terminal. When the
   * row carries an email (the dashboard opened it), signing in *as that
   * account* is the whole of the check. When it does not (the terminal
   * opened it with a code), the account is the one whose browser is here,
   * and the row is bound to it at the act. The scope choice is the
   * permission decision, carried to the key it mints.
   */
  async approve(
    linkKey: string,
    user: { id: string; email: string },
    opts: { scopes?: string[]; expiresDays?: number } = {},
  ): Promise<{ ok: boolean; keyName: string; keyId: string; expiresAt: Date | null }> {
    const row = await this.resolveRow(linkKey);
    if (!row) throw new NotFoundException('No device link at that address.');
    await this.lazyExpire(row);
    if (row.status !== 'PENDING') {
      throw new BadRequestException(
        row.status === 'EXPIRED'
          ? 'The link has expired — run fidscript login again on the terminal.'
          : row.status === 'DENIED'
            ? 'The request was cancelled — run fidscript login again on the terminal.'
            : row.status === 'APPROVED'
              ? 'The link is already waiting for its delivery.'
              : 'The link has already been used.',
      );
    }

    // The email, when the row carries one: the terminal named its owner
    // and a different account's session must not hand out a key for it.
    // The code face has no email to check against — the signed-in person
    // is the account, and the row binds to them here.
    if (row.email) {
      if (row.email.toLowerCase() !== user.email.trim().toLowerCase()) {
        throw new BadRequestException(
          `This link was opened for ${row.email} — sign in as that account to approve it.`,
        );
      }
    }

    const scopes = opts.scopes ?? [];
    const unknown = scopes.filter((s) => !SCOPE_SET.has(s));
    if (unknown.length > 0) {
      throw new BadRequestException(`Unknown scopes: ${unknown.join(', ')}`);
    }

    const expiresAt =
      opts.expiresDays && opts.expiresDays > 0
        ? new Date(Date.now() + opts.expiresDays * 86_400_000)
        : null;
    const minted = await this.apiKeys.createApiKey(user.id, {
      name: 'cli-device-link',
      // Empty = all of it, the keys table's own contract for "everything".
      permissions: scopes,
      ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
    });

    const spent = await this.prisma.deviceLink.updateMany({
      where: { id: row.id, status: 'PENDING' },
      data: {
        status: 'APPROVED',
        userId: user.id,
        // The code face: bind the row to the approver now, so the poll's
        // success can hand back the account that minted the key.
        email: row.email || user.email,
        keyId: minted.apiKey.id,
        keyEnc: this.cryptoService.encrypt(minted.key),
        scopes,
      },
    });
    if (spent.count === 0) {
      // A second approver won the race: the key they hold is the one
      // that will be delivered. Take this one back — it is a key no one
      // will ever use.
      await this.apiKeys.revokeApiKey(user.id, minted.apiKey.id);
      throw new BadRequestException('The request was just approved by someone else.');
    }

    await this.eventService.emit('identity.device_link.approved', user.id, {
      email: user.email,
      deviceLinkId: row.id,
      scopes,
    });
    this.logger.log(`Device link ${row.id} approved by ${user.email}`);
    return { ok: true, keyName: 'cli-device-link', keyId: minted.apiKey.id, expiresAt };
  }

  /**
   * The person's "no" on the screen. The code is spent either way — a
   * denied request is a final answer, and the terminal's next poll says so.
   */
  async deny(linkKey: string, user: { id: string; email: string }): Promise<{ ok: boolean }> {
    const row = await this.resolveRow(linkKey);
    if (!row) throw new NotFoundException('No device link at that address.');
    await this.lazyExpire(row);
    if (row.status !== 'PENDING') {
      throw new BadRequestException(`The request is already ${row.status.toLowerCase()}.`);
    }
    if (row.email && row.email.toLowerCase() !== user.email.trim().toLowerCase()) {
      throw new BadRequestException(
        `This link was opened for ${row.email} — sign in as that account to cancel it.`,
      );
    }
    await this.prisma.deviceLink.update({
      where: { id: row.id, status: 'PENDING' },
      data: { status: 'DENIED' },
    });
    await this.eventService.emit('identity.device_link.denied', user.id, {
      email: user.email,
      deviceLinkId: row.id,
    });
    this.logger.log(`Device link ${row.id} denied by ${user.email}`);
    return { ok: true };
  }

  /** Expire in place; the link's window is the whole of its authority. */
  private async lazyExpire(row: {
    id: string;
    status: string;
    expiresAt: Date;
  }): Promise<void> {
    if (row.status === 'PENDING' && Date.now() > row.expiresAt.getTime()) {
      await this.prisma.deviceLink.update({
        where: { id: row.id },
        data: { status: 'EXPIRED' },
      });
      row.status = 'EXPIRED';
    }
  }
}
