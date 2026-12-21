import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { JwtTokenVerifier } from '@/common/jwt-token-verifier.service';
import { ConfigService } from '@nestjs/config';

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export interface RefreshTokenPayload { sub: string; type: 'refresh'; sessionId: string; }

@Injectable()
export class AuthTokenService {
  constructor(
    private prisma: PrismaService,
    private verifier: JwtTokenVerifier,
    private eventService: EventService,
    private config: ConfigService,
  ) {}

  /**
   * Spend a refresh token for a fresh access token.
   *
   * A refresh must NOT revoke the thing it is refreshing, and it must NOT
   * create a new session row on every call. The old path did both — it
   * flipped the session's `expiresAt` to the epoch and returned a new session —
   * so two refreshes racing (the console's middleware, its proxy and a server
   * component all renewing in the same instant) would 401 the sibling and
   * end the session mid-use: the "it logged me out of nowhere" case.
   *
   * Now: the session row is the revocation record and it outlives individual
   * access tokens. A refresh that names a live session succeeds and *slides*
   * that session's window forward, so an account that keeps coming back is
   * never bounced while an idle one lapses. No revoke, no recreate, no
   * rotation — concurrent refreshes all succeed.
   */
  async refreshToken(refreshToken: string) {
    let payload: RefreshTokenPayload;
    try {
      payload = this.verifier.verify(refreshToken) as RefreshTokenPayload;
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload.type !== 'refresh') throw new UnauthorizedException('Invalid token type');
    if (!payload.sessionId) throw new UnauthorizedException('Invalid refresh token');

    const session = await this.prisma.session.findFirst({
      where: { id: payload.sessionId, userId: payload.sub, expiresAt: { gt: new Date() } },
      select: { id: true, ipAddress: true, expiresAt: true },
    });
    if (!session) throw new UnauthorizedException('Session revoked or expired');

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, name: true, role: true },
    });
    if (!user) throw new UnauthorizedException('User not found');

    // Slide the window forward on use. A refresh that fails to write it is
    // not fatal — the access token still goes out and the session keeps its
    // previous expiry.
    const refreshDays = Number(this.config.get<string>('REFRESH_TOKEN_DAYS')) || 7;
    const newExpiry = new Date(Date.now() + refreshDays * 24 * 60 * 60 * 1000);
    await this.prisma.session.update({
      where: { id: session.id },
      data: { expiresAt: newExpiry },
    }).catch(() => {});

    await this.eventService.emit(
      'identity.token.refreshed',
      null,
      { rotatedFrom: session.id },
      { actorId: user.id, actorType: 'user', resourceType: 'session', resourceId: session.id },
    );

    return { user, session };
  }

  get accessTokenTtl() { return ACCESS_TOKEN_TTL_SECONDS; }
}

