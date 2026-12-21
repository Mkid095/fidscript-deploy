/**
 * The platform's own published hostnames — one builder, one source.
 *
 * Every project is published at `{slug}.{PROJECT_SUBDOMAIN_ZONE}`: a
 * first-level subdomain on the platform's OWN zone (first generation:
 * `*.fidscript.com`, covered by the wildcard DNS record and the lego-
 * issued `*.fidscript.com` certificate the entrypoint serves by default).
 * This service is the ONLY place that shape is constructed — the runner,
 * the route builder, the DNS writers and the instructions all ask it, so
 * changing the hostname architecture is a change in exactly one file,
 * never a hunt through ten.
 *
 * Retired generations, kept for redirects and migration:
 *   - `{slug}.apps.{PLATFORM_DOMAIN}` — the nested namespace (the wildcard
 *     cert does not cover two-level names); 308s to the first-level host.
 *   - `{slug}.deploy.fidscript.com` — the second generation the platform
 *     ran while `PLATFORM_DOMAIN` was `deploy.fidscript.com`; 308s to
 *     the first-level host.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';

@Injectable()
export class PlatformHostnamesService {
  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
  ) {}

  /** The platform's deployment domain: `fidscript.com` on the platform,
      whatever `PLATFORM_DOMAIN` says elsewhere. */
  get platformDomain(): string {
    return this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com');
  }

  /**
   * The zone project subdomains are published on: `fidscript.com`
   * (first generation) by default. Kept a separate knob from
   * `PLATFORM_DOMAIN` because the latter still anchors the platform's
   * mail identity — flipping the project zone must not move system
   * mail, the mail host or the DNS zone the platform's own services
   * answer on.
   */
  get projectSubdomainZone(): string {
    return this.config.get<string>('PROJECT_SUBDOMAIN_ZONE', 'fidscript.com');
  }

  /** The project's published host: `{slug}.fidscript.com`. */
  defaultHost(slug: string): string {
    return `${slug}.${this.projectSubdomainZone}`;
  }

  /** The project's published host, resolved from its own row. */
  async platformHost(projectId: string): Promise<string> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { slug: true },
    });
    return this.defaultHost(project?.slug ?? 'app');
  }

  /**
   * The retired second-generation host `{slug}.deploy.{zone}`, for the 308
   * that keeps old links alive while the first-level name becomes the
   * answer. The legacy zone is configurable (`LEGACY_DEPLOY_ZONE`) and
   * defaults to the platform's own domain, so a foreign install never
   * hardcodes fidscript.com — it redirects from its OWN retired zone (or,
   * when that zone equals the project zone, from nothing: a self-redirect
   * would loop, so null).
   */
  legacyDeployHost(slug: string): string | null {
    const zone = this.config.get<string>(
      'LEGACY_DEPLOY_ZONE',
      this.platformDomain,
    );
    const host = `${slug}.deploy.${zone}`;
    return host === this.defaultHost(slug) ? null : host;
  }

  /** The legacy host, for redirects and migration: `{slug}.apps.{domain}`. */
  legacyHost(slug: string): string {
    return `${slug}.apps.${this.platformDomain}`;
  }

  /**
   * A stored host in the legacy shape, rewritten to the current one.
   * Anything that is not the platform's legacy host comes back unchanged —
   * custom domains are someone else's problem, not this one.
   */
  modernize(storedHost: string): string {
    const marker = `.apps.${this.platformDomain}`;
    return storedHost.includes(marker)
      ? storedHost.replace(marker, `.${this.platformDomain}`)
      : storedHost;
  }
}
