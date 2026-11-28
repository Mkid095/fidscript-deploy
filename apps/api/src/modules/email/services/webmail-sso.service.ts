import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';

/**
 * Single sign-on into the project's webmail.
 *
 * The dashboard's "Open webmail" on a mailbox lands the person in webmail
 * already signed in *as that mailbox* — no password typed, no password
 * stored. The platform keeps no readable mailbox credential, so it cannot
 * hand one to webmail; instead it mints a short-lived, HMAC-signed link and
 * webmail redeems it, acting through its own Stalwart admin credential.
 *
 * The link is the only artifact that crosses from the platform to webmail.
 * It is bound to the exact mailbox + project, expires in under a minute,
 * and is single-use, so a leaked URL is worthless even briefly.
 */
@Injectable()
export class WebmailSsoService {
  private readonly logger = new Logger(WebmailSsoService.name);

  constructor(private config: ConfigService) {}

  /**
   * Mint a signed webmail link for one mailbox.
   *
   * `email` is the mailbox's full address, `accountId` its Stalwart JMAP
   * id (webmail targets it when acting through the admin credential), and
   * `projectId` binds the grant to the issuing project.
   */
  issue(input: {
    email: string;
    accountId: string;
    projectId: string;
  }): { url: string; expiresAt: number } {
    const secret = this.secret();
    if (!secret) {
      this.logger.warn(
        'A webmail SSO link was requested but the platform has no SSO secret — ' +
          'refusing. Set WEBMAIL_SSO_SECRET (or its _FILE).',
      );
      throw new BadRequestException(
        'Webmail sign-on is not configured on this platform',
      );
    }
    const exp = Date.now() + 60_000;
    const payload = {
      v: 1,
      email: input.email,
      accountId: input.accountId,
      projectId: input.projectId,
      exp,
      nonce: crypto.randomBytes(16).toString('base64url'),
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto
      .createHmac('sha256', secret)
      .update(body, 'utf8')
      .digest('hex');
    const token = `${body}.${sig}`;
    return { url: `${this.webmailBase()}/sso?token=${encodeURIComponent(token)}`, expiresAt: exp };
  }

  /**
   * The webmail host the link points at.
   *
   * A deployment names it with WEBMAIL_BASE_URL; otherwise the platform
   * derives it from its own domain, the same way the onboarding email does.
   */
  private webmailBase(): string {
    const explicit = this.config.get<string>('WEBMAIL_BASE_URL', '').trim();
    if (explicit) return explicit.replace(/\/+$/, '');
    const platform = this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com');
    return `https://webmail.${platform}`;
  }

  /** The shared signing secret, from the environment or the file the installer writes. */
  private secret(): string {
    const fromEnv = this.config.get<string>('WEBMAIL_SSO_SECRET', '');
    if (fromEnv) return fromEnv.trim();
    const file = this.config.get<string>(
      'WEBMAIL_SSO_SECRET_FILE',
      '/run/secrets/webmail_sso_secret',
    );
    try {
      if (!fs.existsSync(file)) return '';
      return fs.readFileSync(file, 'utf8').trim();
    } catch {
      return '';
    }
  }
}
