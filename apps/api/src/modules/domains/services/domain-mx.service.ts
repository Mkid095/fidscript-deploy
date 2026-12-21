import { Injectable } from '@nestjs/common';
import { classifyMxAnswer } from '@/modules/domains/dns/foreign-detector';

/**
 * The incumbent-mail sniff: which vendor's MX already stands on the domain.
 *
 * The classification lives in the shared detector (so the add-domain flow and
 * the activation wizard's "we detected Resend/Google/…" notice agree), and
 * Resend is disambiguated from the bare SES MX it rides on.
 */
@Injectable()
export class DomainMxService {
  async checkMxRecords(domain: string): Promise<{ hasMx: boolean; provider: string }> {
    try {
      const resp = await (await import('axios')).default.get(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`,
        { headers: { Accept: 'application/dns-json' }, timeout: 8_000 },
      );
      if (resp.data?.Answer?.length > 0) {
        const hosts = resp.data.Answer.map((a: any) => a.data as string);
        const provider = classifyMxAnswer(hosts);
        return { hasMx: true, provider: provider || 'CUSTOM' };
      }
    } catch { /* ignore */ }
    try {
      const { execSync } = require('child_process');
      const out = execSync(`dig +short MX ${domain} 2>/dev/null`, { timeout: 8_000 }).toString().trim();
      if (out && !out.includes('no MX')) {
        const hosts = out
          .split('\n')
          .map((line: string) => line.trim().split(/\s+/).slice(1).join(' '))
          .filter(Boolean);
        const provider = classifyMxAnswer(hosts);
        return { hasMx: true, provider: provider || 'CUSTOM' };
      }
    } catch { /* ignore */ }
    return { hasMx: false, provider: '' };
  }
}
