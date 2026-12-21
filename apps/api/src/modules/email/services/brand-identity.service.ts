import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { MinioProvider } from '@/modules/storage/providers/minio.provider';
import { DnsEngineService } from '@/modules/domains/dns/dns-engine.service';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';

/**
 * EmailBrandIdentityService — the organisation's face on mail.
 *
 * Two records belong to the *domain*, not to any mailbox: the DMARC policy
 * (what receiving providers may do with mail that fails authentication) and
 * the BIMI logo (the brand mark the inboxes that show one point at, via the
 * `_bimi` TXT). Both ride on the domain's own DNS connection through the
 * shared writer, and both are reported against the zone's actual state.
 *
 * Personal mailbox avatars are a separate system (the webmail's own picture,
 * then a Gravatar, then initials); this is the domain-level identity layer,
 * and the two are deliberately kept apart.
 */

const DMARC_POLICIES = ['none', 'quarantine', 'reject'] as const;
type DmarcPolicy = (typeof DMARC_POLICIES)[number];

/**
 * The logo's contract, per format: small enough for an inbox to fetch,
 * square (the mark sits in a round slot), self-contained.
 *
 * SVG is the BIMI-spec format — inboxes render it directly — and gets the
 * strictest cap and the self-containment rules. PNG and JPEG are accepted so
 * a brand mark that only exists as a raster can still be published; they
 * carry a roomier cap and are checked square by their header dimensions.
 */
const SVG_MAX_BYTES = 32 * 1024;
const RASTER_MAX_BYTES = 128 * 1024;
const LOGO_FORMATS: Record<
  string,
  { ext: 'svg' | 'png' | 'jpg'; maxBytes: number; label: string }
> = {
  'image/svg+xml': { ext: 'svg', maxBytes: SVG_MAX_BYTES, label: 'SVG' },
  'image/png': { ext: 'png', maxBytes: RASTER_MAX_BYTES, label: 'PNG' },
  'image/jpeg': { ext: 'jpg', maxBytes: RASTER_MAX_BYTES, label: 'JPEG' },
};
/** The platform bucket the logos live in, served publicly (anonymous read). */
const BIMI_BUCKET = 'bimi';

@Injectable()
export class EmailBrandIdentityService {
  private readonly logger = new Logger(EmailBrandIdentityService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private minio: MinioProvider,
    private engine: DnsEngineService,
    private mailDns: MailDnsService,
  ) {}

  private async domainFor(projectId: string, domainId: string) {
    const domain = await this.prisma.emailDomain.findFirst({
      where: { id: domainId, projectId },
    });
    if (!domain) throw new NotFoundException('Mail domain not found');
    return domain;
  }

  /**
   * The DMARC policy and BIMI state, with what the zone actually says. The
   * zone half is read through the project's own provider — the same one the
   * writer uses — so "is it live?" is answered about the real zone.
   */
  async state(projectId: string, domainId: string) {
    const domain = await this.domainFor(projectId, domainId);
    const provider = await this.engine.providerFor(projectId).catch(() => null);
    let bimiInZone = false;
    let dmarcInZone = false;
    if (provider) {
      const zoneId = await provider.getZoneId(domain.domain).catch(() => null);
      if (zoneId) {
        const [bimiTxt, dmarcTxt] = await Promise.all([
          provider.listRecords({ zoneId, name: `_bimi.${domain.domain}`, type: 'TXT' }).catch(() => []),
          provider.listRecords({ zoneId, name: `_dmarc.${domain.domain}`, type: 'TXT' }).catch(() => []),
        ]);
        bimiInZone = bimiTxt.some((r) => r.content.startsWith('v=BIMI1'));
        dmarcInZone = dmarcTxt.some((r) => r.content.startsWith('v=DMARC1'));
      }
    }
    return {
      domain: domain.domain,
      dmarcPolicy: (domain.dmarcPolicy as DmarcPolicy) ?? 'quarantine',
      bimi: {
        configured: domain.bimiLogoUrl !== null,
        logoUrl: domain.bimiLogoUrl,
        inZone: bimiInZone,
      },
      dmarcInZone,
    };
  }

  /**
   * Set the DMARC enforcement level and re-publish the mail records with it.
   * The row is saved first — the value the next setup/repair uses — then the
   * shared writer re-published with the override so the zone catches up now.
   */
  async setDmarcPolicy(projectId: string, domainId: string, policy: DmarcPolicy) {
    if (!DMARC_POLICIES.includes(policy)) {
      throw new BadRequestException(
        `Unknown DMARC policy "${policy}". One of: ${DMARC_POLICIES.join(', ')}.`,
      );
    }
    const domain = await this.domainFor(projectId, domainId);
    await this.prisma.emailDomain.update({
      where: { id: domain.id },
      data: { dmarcPolicy: policy },
    });

    const result = await this.mailDns
      .republishEmailRecords(projectId, domain.domain, { dmarcPolicy: policy })
      .catch((err) => {
        this.logger.warn(`DMARC re-publish for ${domain.domain}: ${err instanceof Error ? err.message : err}`);
        return null;
      });

    await this.eventService.emit(
      'email.dmarc_policy_set',
      projectId,
      { domainId, domain: domain.domain, policy },
      {},
    );
    return {
      ok: result !== null,
      error: result === null ? 'The records could not be re-published (no DNS connection).' : undefined,
      dmarcRecord: result?.dmarcRecord,
      dmarcWritten: result ? result.dmarc.ok : false,
      policy,
    };
  }

  /**
   * Accept the domain's logo and publish it: validated against BIMI's
   * profile — SVG (≤32 KB, self-contained, square) is the spec format the
   * inboxes render, with PNG / JPEG (≤128 KB, square) accepted for a mark
   * that only exists as a raster — then served from the platform's public
   * object store and pointed at by the `_bimi` record.
   */
  async uploadLogo(
    projectId: string,
    domainId: string,
    file: Express.Multer.File | undefined,
  ): Promise<{
    ok: boolean;
    logoUrl: string | null;
    bimiRecord: string | null;
    bimiWritten: boolean;
    error?: string;
  }> {
    const domain = await this.domainFor(projectId, domainId);
    if (!file || file.size === 0) {
      throw new BadRequestException(
        'The logo is expected in the file field — choose a file first.',
      );
    }

    // Which format it is, by the part's own content type (with the
    // extension as a fallback for clients that leave it off).
    const mime = (file.mimetype || '').toLowerCase();
    const format = LOGO_FORMATS[mime] ?? this.formatFromName(file.originalname);
    if (!format) {
      throw new BadRequestException(
        'The logo must be an SVG, PNG, or JPEG image.',
      );
    }
    if (file.size > format.maxBytes) {
      throw new BadRequestException(
        `The logo is ${file.size} bytes; the ${format.label} limit is ${format.maxBytes} (${format.maxBytes / 1024} KB).`,
      );
    }

    // The format's own contract: SVG must be self-contained and square; a
    // raster must actually be the format it claims and be square.
    if (format.ext === 'svg') {
      const problem = this.logoProblem(file.buffer.toString('utf8'));
      if (problem) throw new BadRequestException(problem);
    } else {
      const problem = this.rasterProblem(file.buffer, format.ext);
      if (problem) throw new BadRequestException(problem);
    }

    const key = `${domain.id}.${format.ext}`;
    const contentType =
      mime ||
      ({ svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg' }[format.ext]);
    await this.minio.ensurePublicReadBucket(BIMI_BUCKET);
    await this.minio.upload(key, file.buffer, contentType, undefined, BIMI_BUCKET);
    const logoUrl = this.minio.publicUrl(key, BIMI_BUCKET);

    await this.prisma.emailDomain.update({
      where: { id: domain.id },
      data: { bimiLogoKey: key, bimiLogoUrl: logoUrl },
    });

    const result = await this.mailDns
      .republishEmailRecords(projectId, domain.domain, { bimiLogoUrl: logoUrl })
      .catch((err) => {
        this.logger.warn(`BIMI publish for ${domain.domain}: ${err instanceof Error ? err.message : err}`);
        return null;
      });

    await this.eventService.emit(
      'email.bimi_logo_set',
      projectId,
      { domainId: domain.id, domain: domain.domain, logoUrl },
      {},
    );
    return {
      ok: true,
      logoUrl,
      bimiRecord: result?.bimiRecord ?? `v=BIMI1; l=${logoUrl}`,
      bimiWritten: result ? result.bimi.ok : false,
      error: result === null ? 'The _bimi record could not be written (no DNS connection).' : undefined,
    };
  }

  /** Remove the logo and the record that points at it. */
  async removeLogo(projectId: string, domainId: string) {
    const domain = await this.domainFor(projectId, domainId);
    if (!domain.bimiLogoUrl && !domain.bimiLogoKey) {
      throw new BadRequestException('This domain has no logo to remove.');
    }
    if (domain.bimiLogoKey) {
      await this.minio.delete(domain.bimiLogoKey, undefined, BIMI_BUCKET).catch(() => undefined);
    }
    await this.prisma.emailDomain.update({
      where: { id: domain.id },
      data: { bimiLogoKey: null, bimiLogoUrl: null },
    });
    // The ledger row (when written through the engine) is what a domain
    // deprovision clears; here the record itself is removed from the zone.
    await this.engine
      .removeRecord(projectId, domain.domain, 'TXT', `_bimi.${domain.domain}`)
      .catch(() => undefined);
    await this.eventService.emit(
      'email.bimi_logo_removed',
      projectId,
      { domainId: domain.id, domain: domain.domain },
      {},
    );
    return { ok: true };
  }

  /**
   * The format from the filename, when the upload part carried no content
   * type (some clients omit it). Only the accepted names count.
   */
  private formatFromName(
    originalname: string | undefined,
  ): (typeof LOGO_FORMATS)[string] | null {
    if (!originalname) return null;
    const ext = originalname.split('.').pop()?.toLowerCase();
    switch (ext) {
      case 'svg':
        return LOGO_FORMATS['image/svg+xml'];
      case 'png':
        return LOGO_FORMATS['image/png'];
      case 'jpg':
      case 'jpeg':
        return LOGO_FORMATS['image/jpeg'];
      default:
        return null;
    }
  }

  /**
   * The raster's contract, enforced at the door: really the format it claims
   * (magic bytes), and square — a non-square mark stretches in the round
   * slot. The dimensions come straight off the header, so a truncated or
   * mislabeled file is rejected, not stored.
   */
  private rasterProblem(buffer: Buffer, ext: 'png' | 'jpg'): string | null {
    if (ext === 'png') {
      // PNG: signature, then IHDR — width at 16, height at 20, big-endian.
      const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (!buffer.subarray(0, 8).equals(signature)) return 'The logo is not a valid PNG file.';
      if (buffer.length < 24) return 'The PNG logo is truncated.';
      const w = buffer.readUInt32BE(16);
      const h = buffer.readUInt32BE(20);
      if (w === 0 || h === 0) return 'The PNG logo has no dimensions.';
      if (w !== h) return 'The logo must be square (its width and height must match).';
      return null;
    }
    // JPEG: SOI, then scan the segments for a SOF marker that carries size.
    if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return 'The logo is not a valid JPEG file.';
    const dims = this.jpegDimensions(buffer);
    if (!dims) return 'The JPEG logo could not be read (unsupported or truncated).';
    if (dims.w !== dims.h) {
      return 'The logo must be square (its width and height must match).';
    }
    return null;
  }

  /** A JPEG's width/height, from its first size-carrying SOF marker. */
  private jpegDimensions(buffer: Buffer): { w: number; h: number } | null {
    let i = 2;
    while (i + 9 < buffer.length) {
      if (buffer[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buffer[i + 1];
      // SOF0–SOF15 carry dimensions, except DHT (C4), JPG (C8) and DAC (CC).
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        const h = buffer.readUInt16BE(i + 5);
        const w = buffer.readUInt16BE(i + 7);
        return w > 0 && h > 0 ? { w, h } : null;
      }
      // Non-SOF segment: skip its length-prefixed payload.
      if (marker >= 0xd0 && marker <= 0xd9) {
        i += 2; // RST/SOI/EOI: no payload
        continue;
      }
      if (i + 3 >= buffer.length) return null;
      const len = buffer.readUInt16BE(i + 2);
      i += 2 + len;
    }
    return null;
  }

  /**
   * The logo's contract, enforced at the door: a small, self-contained,
   * square SVG. Anything it references across the network would leak the
   * logo's context, and receivers are told to discard it.
   */
  private logoProblem(svg: string): string | null {
    const text = svg.trim();
    if (!/<svg[\s>]/i.test(text)) {
      return 'The logo must be an SVG document.';
    }
    if (/<(image|use)\b[^>]*(xlink:)?href\s*=\s*["']https?:/i.test(text)) {
      return 'The logo may not reference external images.';
    }
    if (/@import/i.test(text)) {
      return 'The logo may not import external stylesheets.';
    }
    if (/<script|<foreignObject/i.test(text)) {
      return 'The logo may not contain script or foreign content.';
    }
    // Square: a viewBox whose two numbers differ, or width/height that do
    // not match, would stretch in a round slot.
    const vb = text.match(/viewBox\s*=\s*["']([\d.\s-]+)["']/i);
    if (vb) {
      const [, , , w, h] = vb[1].trim().split(/\s+/);
      if (w && h && Number(w) !== Number(h)) {
        return 'The logo must be square (a 1:1 viewBox).';
      }
    }
    const w = text.match(/width\s*=\s*["']([\d.]+)[a-z%]*["']/i);
    const h = text.match(/height\s*=\s*["']([\d.]+)[a-z%]*["']/i);
    if (w && h && w[1] !== h[1]) {
      return 'The logo must be square (its width and height must match).';
    }
    return null;
  }
}
