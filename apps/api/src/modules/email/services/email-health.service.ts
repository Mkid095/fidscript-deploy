import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as net from 'node:net';
import * as tls from 'node:tls';

export interface PlatformHealthProbe {
  probedAt: string;
  /** The STARTTLS listener (plaintext banner, no handshake needed). */
  smtp: { ok: boolean; host: string; port: number; error?: string };
  /** The implicit-TLS submission listener, reported for the identity chain. */
  submissionTlsPort: number;
  ehloHost: string | null;
  outboundIp: string | null;
  dmarcRua: string | null;
  submissionUser: string | null;
}

/**
 * EmailHealthService — the live "is the mail platform healthy right now"
 * probe the operations centre runs on demand. Deliberately small:
 *
 *   - opens a raw socket to the Stalwart submission port and reads the
 *     greeting (no credentials — it only proves the SMTP listener is up
 *     and answering);
 *   - reports the configured EHLO hostname + outbound IP + DMARC RUA so an
 *     operator sees the identity chain in one glance;
 *   - never persists, never mutates.
 *
 * The persisted, trend-able half of the operations centre (DKIM selector
 * lifecycle, blocklist samples, delivery counts, usage vs limit, mailbox
 * poll activity) lives in the database and is read by the controller. This
 * service is only the "is it up *now*" piece.
 */
@Injectable()
export class EmailHealthService {
  private readonly logger = new Logger(EmailHealthService.name);

  constructor(private config: ConfigService) {}

  async probe(): Promise<PlatformHealthProbe> {
    const host = this.config.get<string>('STALWART_JMAP_HOST') || '10.0.8.2';
    const smtpHost = this.config.get<string>('STALWART_SMTP_HOST') || host;
    // The submission port the send path actually uses (implicit TLS, 465).
    const port = Number(this.config.get<string>('STALWART_SMTP_PORT', '465'));
    const ehloHost = this.config.get<string>('STALWART_EHLO_HOSTNAME') || null;
    const outboundIp =
      this.config.get<string>('EMAIL_OUTBOUND_IPS')?.split(',')[0]?.trim() ||
      this.config.get<string>('SERVER_IP') ||
      null;
    const dmarcRua = this.config.get<string>('DMARC_RUA_MAILBOX') || null;
    const submissionUser = this.config.get<string>('SMTP_SUBMISSION_USER') || null;

    const smtp = await this.tlsGreeting(smtpHost, port);

    return {
      probedAt: new Date().toISOString(),
      smtp: { ok: smtp.ok, host: smtpHost, port, error: smtp.error },
      submissionTlsPort: port,
      ehloHost,
      outboundIp,
      dmarcRua,
      submissionUser,
    };
  }

  /**
   * The submission port is implicit TLS — a raw TCP read times out because
   * the server is waiting for a ClientHello, which reads as "down" even when
   * it is up. So the probe speaks TLS: `secureConnect` (any certificate,
   * self-signed is fine) proves the listener is alive and doing a handshake.
   * The STARTTLS banner is not a substitute for this — on 465 there is no
   * plaintext banner at all.
   */
  private tlsGreeting(host: string, port: number): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      let socket: net.Socket | null = null;
      let settled = false;
      const finish = (r: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        try {
          socket?.destroy();
        } catch {
          /* ignore */
        }
        resolve(r);
      };
      const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), 4000);
      socket = tls.connect(
        { host, port, rejectUnauthorized: false, servername: host },
        () => {
          clearTimeout(timer);
          finish({ ok: true });
        },
      );
      socket.on('error', (err: Error) => {
        clearTimeout(timer);
        finish({ ok: false, error: err.message });
      });
    });
  }
}
