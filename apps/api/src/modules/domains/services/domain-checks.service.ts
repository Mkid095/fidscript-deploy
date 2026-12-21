import { Injectable, Inject } from '@nestjs/common';
import * as https from 'https';
import axios from 'axios';
import { DnsProvider } from '@/modules/domains/providers/dns-provider.interface';

@Injectable()
export class DomainChecksService {
  constructor(@Inject('DNS_PROVIDER') private dnsProvider: DnsProvider) {}

  /**
   * Start the certificate's journey before a person asks for the domain.
   *
   * Traefik requests a certificate the first time HTTPS is spoken to a
   * route — which, left alone, is the first visitor. One self-signed-
   * tolerant request from the platform starts the ACME dance the moment
   * the route exists, and the result is ignored: this is a knock on the
   * door, not a check.
   */
  async prewarmCertificate(domain: string): Promise<void> {
    try {
      await axios.get(`https://${domain}/`, {
        timeout: 6_000,
        validateStatus: () => true,
        httpsAgent: new https.Agent({ rejectUnauthorized: false }),
      });
    } catch {
      // Nothing yet — no route, no DNS, no certificate. The checks that
      // follow say what is missing; this only ever starts the work.
    }
  }

  /**
   * Whether the domain answers through Cloudflare's proxy.
   *
   * A proxied domain terminates TLS at Cloudflare's edge first; the origin
   * certificate still has to be valid for Full (strict), and HTTP-01
   * cannot reach the origin. The response's own headers say it best.
   */
  async detectProxy(
    domain: string,
  ): Promise<'proxied' | 'dns_only' | 'unknown'> {
    try {
      const response = await axios.get(`https://${domain}/`, {
        timeout: 8_000,
        validateStatus: () => true,
        httpsAgent: new https.Agent({ rejectUnauthorized: false }),
        headers: { 'User-Agent': 'FIDScript-domain-check' },
      });
      const headers = response.headers ?? {};
      if (
        headers['cf-ray'] ||
        String(headers['server'] ?? '')
          .toLowerCase()
          .includes('cloudflare')
      ) {
        return 'proxied';
      }
      return 'dns_only';
    } catch {
      return 'unknown';
    }
  }

  async checkDnsPropagation(domain: {
    domain: string;
    dnsMode: string;
  }): Promise<boolean> {
    if (domain.dnsMode === 'cloudflare_auto') {
      const zoneId = await this.dnsProvider.getZoneId(domain.domain);
      if (!zoneId) return false;
      const records = await this.dnsProvider.listRecords({
        zoneId,
        name: domain.domain,
      });
      return records.length > 0;
    }
    try {
      const resp = await axios.get(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain.domain)}&type=A`,
        { headers: { Accept: 'application/dns-json' }, timeout: 8_000 },
      );
      return (resp.data?.Answer?.length ?? 0) > 0;
    } catch {
      /* ignore */
    }
    try {
      const { execSync } = require('child_process');
      const out = execSync(`dig +short ${domain.domain} 2>/dev/null`, {
        timeout: 8_000,
      })
        .toString()
        .trim();
      return out.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Whether the domain's OWN hostname reaches a running app at the edge.
   *
   * This is the check that caught nothing on 2026-12-14, when a failed
   * deployment left soostori.co.ke's router unpublished and the edge
   * answered the customer's hostname with Traefik's default 404 for hours
   * — while this method happily reported "routed". A 404 was accepted as
   * proof of routing, and the platform's own default-404 (no router
   * matched this host) is exactly a 404. The two are told apart by
   * signature: Traefik's no-match response is `text/plain` with the verbatim
   * body "404 page not found"; an app that reached its own 404 page answers
   * html/json. So:
   *
   *   2xx/3xx                 → routed (the app or a redirect answered)
   *   app-style 404           → routed (the request reached the app)
   *   edge default 404        → NOT routed (no router matched the host)
   *   5xx                     → NOT routed (router points at a dead service)
   *   TLS handshake failure   → routed (the edge answered; the SSL check
   *                              owns the certificate verdict)
   *   DNS/connect failure     → NOT routed
   */
  async checkHttpRouting(domain: { domain: string }): Promise<boolean> {
    let response: {
      status: number;
      data: unknown;
      headers: Record<string, unknown>;
    };
    try {
      response = await axios.get(`https://${domain.domain}/`, {
        timeout: 10_000,
        // Every status is a CLASS we read below — none of them throws.
        validateStatus: (s) => s < 600,
        httpsAgent: new https.Agent({ rejectUnauthorized: false }),
        maxRedirects: 5,
      });
    } catch (err) {
      const code: string = (err as { code?: string })?.code ?? '';
      const msg = err instanceof Error ? err.message : String(err);
      // A certificate the handshake rejects is an SSL-dimension fault —
      // the edge answered, so routing reached it. The SSL check reports it.
      if (code.startsWith('ERR_TLS') || /self.?signed|certificate|expired|unable to verify/i.test(msg)) {
        return true;
      }
      // A name that does not resolve and an edge that will not connect
      // both mean "no routing".
      return !(
        ['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code) ||
        /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|getaddrinfo|ENETUNREACH/.test(msg)
      );
    }

    if (response.status < 400) return true;
    // 5xx at the edge is a router pointing at a service that is not
    // answering — the dead-container 502 the route comments warn about.
    if (response.status >= 500) return false;

    // 404: only the edge's no-match page fails the check. Its signature is
    // a verbatim "404 page not found" in plain text; anything else with a
    // 404 reached an app that answered it.
    const body =
      typeof response.data === 'string'
        ? response.data
        : JSON.stringify(response.data ?? '');
    const contentType = String(response.headers?.['content-type'] ?? '');
    return !(
      body.trim().toLowerCase() === '404 page not found' &&
      contentType.includes('text/plain')
    );
  }

  async checkSsl(domain: { domain: string }): Promise<boolean> {
    try {
      const resp = await axios.get(
        `https://${domain.domain}/.well-known/fidscript`,
        {
          timeout: 10_000,
          validateStatus: (s) => s < 500,
          httpsAgent: new https.Agent({ rejectUnauthorized: true }),
        },
      );
      return resp.status < 400 || resp.status === 404;
    } catch {
      return false;
    }
  }

  async getSslExpiresInDays(domain: {
    domain: string;
  }): Promise<number | null> {
    return new Promise((resolve) => {
      const req = https.request(
        {
          hostname: domain.domain,
          port: 443,
          path: '/',
          method: 'HEAD',
          timeout: 8_000,
        },
        (res: any) => {
          // The certificate lives on the TLS socket, not on the response.
          const cert =
            res.socket?.getPeerCertificate?.(true) ??
            res.getPeerCertificate?.(true);
          req.destroy();
          if (!cert?.valid_to) {
            resolve(null);
            return;
          }
          const expiry = new Date(cert.valid_to);
          if (Number.isNaN(expiry.getTime())) {
            resolve(null);
            return;
          }
          resolve(Math.ceil((expiry.getTime() - Date.now()) / 86_400_000));
        },
      );
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.end();
    });
  }

  /**
   * Check email DNS records: MX, SPF, DKIM (if selector set), DMARC.
   * Returns true only if at least MX + SPF are found (DKIM and DMARC are recommended, not required).
   */
  async checkEmailRecords(domain: {
    domain: string;
    dnsMode: string;
  }): Promise<boolean> {
    try {
      const [mxResp, spfResp] = await Promise.all([
        this.dnsQuery(domain.domain, 'MX'),
        this.dnsQuery(domain.domain, 'TXT'),
      ]);

      const hasMx = (mxResp.data?.Answer ?? []).length > 0;
      const txtRecords: string[] = (spfResp.data?.Answer ?? []).map(
        (a: any) => a.data as string,
      );
      const hasSpf = txtRecords.some((r) => r.includes('v=spf1'));

      // DMARC is optional but checked if present
      let hasDmarc = false;
      try {
        const dmarcResp = await this.dnsQuery(`_dmarc.${domain.domain}`, 'TXT');
        const dmarcTxt: string[] = (dmarcResp.data?.Answer ?? []).map(
          (a: any) => a.data as string,
        );
        hasDmarc = dmarcTxt.some((r) => r.includes('v=DMARC1'));
      } catch {
        /* ignore */
      }

      // DKIM: if dkimSelector is known, check it; otherwise just check MX+SPF
      return hasMx && hasSpf;
    } catch {
      return false;
    }
  }

  private async dnsQuery(name: string, type: string) {
    return axios.get(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
      { headers: { Accept: 'application/dns-json' }, timeout: 8_000 },
    );
  }

  /**
   * What the public internet sees for one (name, type), right now.
   *
   * `definite` says whether the answer is trustworthy: a 200 (answers or
   * none) and a DoH NXDOMAIN/SERVFAIL (3xx) are definite; a network failure
   * is not, and the caller must say "can't tell" rather than guess. This is
   * the manual-domain fallback for a record's live status — the provider's
   * own zone is the authority when the account is connected, and this is the
   * best the platform can do when it is not.
   */
  async dohLookup(
    name: string,
    type: string,
  ): Promise<{ values: string[]; definite: boolean }> {
    try {
      const resp = await this.dnsQuery(name, type);
      const values = (resp.data?.Answer ?? []).map((a: any) =>
        String(a.data ?? ''),
      );
      return { values, definite: true };
    } catch (err) {
      // DoH reports NXDOMAIN/SERVFAIL/NOTAUTH as 3xx, and axios throws on
      // any non-2xx: an absent record is a definite "missing", a dead
      // network is not.
      const status = (err as any)?.response?.status;
      if (typeof status === 'number' && status >= 300 && status < 400) {
        return { values: [], definite: true };
      }
      return { values: [], definite: false };
    }
  }

  /**
   * Returns all relevant DNS record types for fingerprinting a domain.
   * Used by DomainReconciliationService to detect DNS changes.
   */
  async getDnsRecordsForFingerprint(domain: {
    domain: string;
  }): Promise<Array<{ type: string; name: string; value: string }>> {
    const recordTypes = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'];
    const records: Array<{ type: string; name: string; value: string }> = [];

    await Promise.allSettled(
      recordTypes.map(async (type) => {
        try {
          const resp = await this.dnsQuery(domain.domain, type);
          const answers: Array<{
            name: string;
            type: number;
            data: string;
            priority?: number;
          }> = resp.data?.Answer ?? [];
          for (const answer of answers) {
            records.push({
              type,
              name: answer.name,
              value:
                type === 'MX'
                  ? `${answer.priority ?? ''} ${answer.data}`.trim()
                  : answer.data,
            });
          }
        } catch {
          /* ignore — record type may not exist */
        }
      }),
    );

    return records;
  }
}
