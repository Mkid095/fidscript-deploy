import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import { join } from 'path';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { deploymentContainerName } from '../runner/container-name';
import { PlatformHostnamesService } from '@/modules/domains/services/platform-hostnames.service';

/**
 * Writes the Traefik routers that publish a deployment's CUSTOM domains —
 * and the 308 redirects that keep the legacy `{slug}.apps.{platform}`
 * hostnames pointing at their first-level successors.
 *
 * The default deployment hostname (`{slug}.{platformDomain}`) is
 * published by Traefik's Docker provider, from the labels the run args
 * put on the container. A custom domain has no such label — and a label
 * could not help anyway, because a domain can be attached to a
 * deployment AFTER the container is running.
 *
 * So the custom domains are published through Traefik's FILE provider
 * instead, into their own file (`dynamic-deployments.yml`) alongside the
 * platform's `dynamic.yml`. Two files, one directory: Traefik's file
 * provider reads every YAML file in the directory it is pointed at, so
 * the platform's routing and the deployments' routing never overwrite
 * each other.
 *
 * The service URL points at the container's NAME on the platform's app
 * network (`fidscript-{slug}-{deploymentId}`), not at its IP — the name
 * is stable and Docker's DNS resolves it, so a container restart does not
 * invalidate the route.
 */
@Injectable()
export class DeploymentRoutesService {
  private readonly logger = new Logger(DeploymentRoutesService.name);

  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
    private eventService: EventService,
    private hostnames: PlatformHostnamesService,
  ) {}

  /**
   * Republish the routes whenever a domain is attached or detached.
   *
   * The domains module owns the domain rows and the deployments module
   * owns the routing, so this listens for the domain events rather than
   * the domains module importing this one — the two modules would
   * otherwise depend on each other in a cycle.
   */
  onModuleInit(): void {
    this.eventService.on('domain.added', () => {
      void this.sync();
    });
    this.eventService.on('domain.deleted', () => {
      void this.sync();
    });
    // The domains module's auto-repair heals an orphaned domain pointer
    // (a customer hostname left pointing at a deployment that never
    // reached SUCCESS) and raises this event when it re-links the name.
    // The republish is THIS module's job — only the deployments module
    // owns the routes file, and the re-sync is what puts the router back.
    this.eventService.on('domain.routing-repaired', () => {
      void this.sync();
    });
  }

  /**
   * A boot-time publish, so a restart never leaves the file provider with a
   * stale generation of the routes (e.g. one written by an older build, or
   * one that still carries pre-migration hostnames). Idempotent: the file is
   * rebuilt from the database, so this is safe on every start.
   */
  onApplicationBootstrap(): void {
    void this.sync();
  }

  /**
   * Rewrite the deployment routers from the current state of the database.
   *
   * Called after a deployment succeeds, after a domain is attached or
   * detached, and after a deployment is removed. It is idempotent: the
   * file is rebuilt from the database every time, so a stale route cannot
   * survive a failed write.
   */
  async sync(): Promise<void> {
    const traefikDir = process.env.TRAEFIK_DYNAMIC_DIR ?? '/etc/traefik';
    const file = join(traefikDir, 'dynamic-deployments.yml');

    let routers: Record<string, unknown> = {};
    let middlewares: Record<string, unknown> = {};
    let services: Record<string, unknown> = {};

    try {
      const allSuccess = await this.prisma.deployment.findMany({
        where: {
          status: 'SUCCESS',
          deploymentUrl: { not: null },
          // A deleted project's routers must not survive a re-sync: the
          // teardown rewrote the file without them, and any later sync —
          // another project's success, a domain change — would put them
          // back on names whose containers are gone, 502ing the edge.
          project: { deletedAt: null },
        },
        include: {
          project: true,
          release: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      // One router per host: every SUCCESS deployment of a project writes
      // the SAME `{slug}` host. Publishing all of them gives Traefik N
      // routers on one host pointing at N containers — the newest one
      // won the DNS record, but on ties the edge picks arbitrarily, and a
      // router to a long-dead container is what 502s the host while the
      // live one sits idle. The newest SUCCESS per project is the one
      // whose container is (or should be) the running answer.
      const latestByProject = new Map<string, (typeof allSuccess)[number]>();
      for (const deployment of allSuccess) {
        if (!latestByProject.has(deployment.projectId)) {
          latestByProject.set(deployment.projectId, deployment);
        }
      }
      const deployments = [...latestByProject.values()];

      // A domain's router follows the RUNNING version of its project, not
      // the row the domain's `deploymentId` currently points at: that
      // pointer moves to the in-flight row the moment a newer deployment
      // is created, and rendering from it is what dropped soostori.co.ke
      // off the edge on 2026-12-14 (a queued/guard-held row owned the
      // name while its router was gone). One batched read, grouped per
      // project.
      //
      // Note: NO `deploymentId: { not: null }` gate. A domain linked
      // BEFORE its project's first successful deployment carries a null
      // pointer (domain-crud creates the row without one), and a gate
      // here is the deadlock that kept autoxmove.com off the edge for
      // two days: unrouted → the health probe fails → the row is never
      // verified → nothing ever links it to a deployment. Routing is a
      // property of the PROJECT's running version; the pointer only
      // matters to the repair executor, not to publication.
      const projectIds = deployments
        .map((d) => d.project?.id)
        .filter((id): id is string => Boolean(id));
      const allCustomDomains = projectIds.length
        ? await this.prisma.domain.findMany({
            where: {
              projectId: { in: projectIds },
              isCustom: true,
            },
          })
        : [];
      const domainsByProject = new Map<string, typeof allCustomDomains>();
      for (const domain of allCustomDomains) {
        const list = domainsByProject.get(domain.projectId) ?? [];
        list.push(domain);
        domainsByProject.set(domain.projectId, list);
      }

      for (const deployment of deployments) {
        const port = this.resolvePort(deployment);
        if (!port) continue;

        // The default hostname is Traefik's Docker provider's job.
        const defaultHost = this.defaultHost(deployment.project.slug);
        // A domain whose certificate has not landed yet still gets its
        // router: an unrouted hostname answers the platform's default, and
        // no later sync brings the router back on its own. The cert
        // resolver keeps trying while the router is up. The domain is the
        // project's attached custom domain (read above from the project,
        // not from this deployment's link), excluding the platform host.
        const custom = (domainsByProject.get(deployment.project.id) ?? []).filter(
          (d) => d.domain && d.domain !== defaultHost,
        );

        const container = deploymentContainerName(
          deployment.project.slug,
          deployment.id,
        );

        // The first-level host `{slug}.{zone}` must answer even for
        // containers still carrying the legacy Docker label (`{slug}.apps.`):
        // the file router routes it to the container by name, so the migrated
        // URL works before any re-deploy refreshes the container's labels.
        //
        // `tls: true` with NO resolver: the entry point's default certificate
        // is the platform's wildcard `*.{platform zone}` (issued by the
        // fidscript-acme-wildcard lego container) — it covers every
        // first-level `{slug}.fidscript.com` name, so no per-host ACME
        // issuance is needed and none races.
        //
        // Priority 101, not 100: two things must lose to this router
        // DETERMINISTICALLY. The platform's `*.fidscript.com` catch-all is a
        // HostRegexp router — on a priority TIE the regex rule's implicit
        // complexity wins, and the request falls to the API edge (404). And
        // the docker-label router of a draining predecessor sits at 100 on
        // the same host; the blue-green flip must be one atomic file write,
        // not a tie. 101 beats both, always.
        const defaultKey = this.routeKey(deployment.id, defaultHost);
        routers[defaultKey] = {
          rule: `Host(\`${defaultHost}\`)`,
          service: defaultKey,
          entryPoints: ['websecure'],
          priority: 101,
          tls: true,
        };
        services[defaultKey] = {
          loadBalancer: {
            servers: [{ url: `http://${container}:${port}` }],
          },
        };

        // The retired second-generation host `{slug}.deploy.fidscript.com`
        // 308s to the first-level name: old links and bookmarks keep
        // working and land on the host the wildcard cert actually covers.
        // The .deploy. name is NOT in the wildcard cert, so this router
        // carries a real DNS-01 resolver (the platform's Cloudflare token
        // owns the zone) instead of `tls: true` — a bare default cert here
        // would be the exact ERR_CERT_AUTHORITY_INVALID the migration kills.
        const legacyDeploy = this.hostnames.legacyDeployHost(deployment.project.slug);
        if (legacyDeploy) {
          const legacyDeployKey = `legacy-deploy-${deployment.id.slice(0, 8)}-${deployment.project.slug}`;
          routers[legacyDeployKey] = {
            rule: `Host(\`${legacyDeploy}\`)`,
            service: defaultKey,
            entryPoints: ['websecure'],
            tls: { certResolver: 'letsencrypt-dns' },
            middlewares: [`${legacyDeployKey}-redirect`],
            priority: 100,
          };
          middlewares[`${legacyDeployKey}-redirect`] = {
            redirectRegex: {
              permanent: true,
              regex: `^(https?)://${legacyDeploy}(/.*)?$`,
              replacement: `$1://${defaultHost}$2`,
            },
          };
        }

        // The legacy host `{slug}.apps.{platform}` 308s at the new
        // `{slug}.{zone}`: old links keep working, and the browser
        // lands on the name the certificate actually covers.
        //
        // A Traefik v3 file-provider service has NO `redirection` field
        // (removed in v3, the v2 `redirection` service shape was a
        // non-standard extension) — the redirect rides on a
        // `redirectRegex` MIDDLEWARE. A router may carry middlewares
        // without a service at all: it answers every request on that
        // host with the 308 and proxies nowhere.
        const legacy = this.legacyHost(deployment.project.slug);
        const legacyKey = `legacy-${deployment.id.slice(0, 8)}-${deployment.project.slug}`;
        routers[legacyKey] = {
          rule: `Host(\`${legacy}\`)`,
          // Traefik v3 still rejects a router with no service at all
          // ("the service is missing on the router") — the redirect
          // middleware terminates the request before proxying, so the
          // service is inert but the field must be present. Reuse the
          // default host's service: same container, never reached.
          service: defaultKey,
          entryPoints: ['websecure'],
          // `tls: true` — the entry point's default (wildcard) cert. A
          // two-level `.apps.` name is not in that cert and never was;
          // the 308 ships the same way it did at the 2026-12-14
          // migration. (The .deploy. router below DOES carry a real
          // resolver: that name is what customers still have open, and
          // a cert mismatch would strand the 308 — and ACME budget is
          // too tight to spend 12 sub-domain certs on a host nobody
          // reaches any more.)
          tls: true,
          middlewares: [`${legacyKey}-redirect`],
          // The still-running containers carry their OLD Docker label
          // (`Host(\`{slug}.apps.\`)`) on the legacy name, and a Docker-
          // provider router at the same priority would beat this one on a
          // collision. Priority 100 makes the 308 win: old links land on
          // the first-level host, whose cert the wildcard answers.
          priority: 100,
        };
        middlewares[`${legacyKey}-redirect`] = {
          redirectRegex: {
            permanent: true,
            regex: `^(https?)://${legacy}(/.*)?$`,
            replacement: `$1://${defaultHost}$2`,
          },
        };

        if (custom.length === 0) continue;

        for (const domain of custom) {
          // Apex AND www in one router: customer zones front www through
          // a CDN (Cloudflare's orange cloud), and the origin the CDN
          // dials is this edge with SNI `www.<domain>` — a router that
          // only knows the apex serves the default cert on that SNI and
          // the CDN 525s it, forever. One combined rule keeps the
          // router count flat; the cert resolver issues per SNI as
          // requests arrive.
          const www = `www.${domain.domain}`;
          const key = this.routeKey(deployment.id, domain.domain);
          routers[key] = {
            rule: `Host(\`${domain.domain}\`) || Host(\`${www}\`)`,
            service: key,
            entryPoints: ['websecure'],
            // Same determinism as the default host: a custom domain a
            // blue-green flip moves must win its host outright, not tie
            // with a router on a container that is being drained.
            // (Customer zones have no platform catch-all, so 100 is
            // enough here — the 101 is reserved for the platform zone.)
            priority: 100,
            tls: { certResolver: this.certResolver(domain) },
          };
          services[key] = {
            loadBalancer: {
              servers: [{ url: `http://${container}:${port}` }],
            },
          };
        }
      }
    } catch (err) {
      this.logger.warn(
        `[deployments] Could not read the deployment routes: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    const yaml = this.render(routers, middlewares, services);
    try {
      // Written atomically: Traefik watches the directory and reads the
      // file the moment it changes. A plain write leaves a window in which
      // the file is half-written, and Traefik rejects the half — with
      // "routers cannot be a standalone element" — which takes the whole
      // file down, routes and all.
      const tmp = `${file}.tmp`;
      await fs.writeFile(tmp, yaml, 'utf8');
      await fs.rename(tmp, file);
      const count = Object.keys(routers).length;
      this.logger.log(
        `[deployments] Traefik deployment routes written (${count} custom domain${count === 1 ? '' : 's'})`,
      );
    } catch (err) {
      // A failure here means the custom domains are not reachable, but the
      // deployment itself is fine — never fail a deployment over it.
      this.logger.warn(
        `[deployments] Could not write ${file}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** The port the container listens on, from the build's detected port. */
  private resolvePort(deployment: any): number | null {
    const detected = deployment.release?.runtimePort;
    if (typeof detected === 'number' && detected > 0) return detected;
    // Fall back to the platform's default for the project type.
    const port = this.configService.get<number>(
      'DEPLOYMENT_DEFAULT_PORT',
      3000,
    );
    return port > 0 ? port : null;
  }

  private defaultHost(slug: string): string {
    return this.hostnames.defaultHost(slug);
  }

  /**
   * The legacy hostname a deployment may still be reachable at, and where a
   * 308 redirect now points: `{slug}.apps.{platform}`.
   */
  private legacyHost(slug: string): string {
    return this.hostnames.legacyHost(slug);
  }

  /**
   * DNS-01 needs a Cloudflare API token for the zone, which the platform
   * only holds for zones it manages. HTTP-01 works for any domain whose
   * A record points at the platform, so it is the safe default for a
   * domain the customer set up themselves.
   */
  private certResolver(domain: any): string {
    return domain.dnsMode === 'cloudflare_auto'
      ? 'letsencrypt-dns'
      : 'letsencrypt-http';
  }

  /** A Traefik-safe identifier for the router and its service. */
  private routeKey(deploymentId: string, domain: string): string {
    const slug = domain.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
    return `deploy-${deploymentId.slice(0, 8)}-${slug}`;
  }

  /**
   * Render the routers and their services as a Traefik dynamic file.
   *
   * **An empty map is not a valid Traefik dynamic file.** Traefik v3 rejects
   * `routers: {}` — and, more importantly, it rejects the WHOLE FILE
   * PROVIDER when one file in the directory is rejected: the error is
   * "routers cannot be a standalone element", and from that moment the edge
   * serves the configuration it had before, silently. Every route written
   * after that — the platform's own, the products', a deployment's — is
   * accepted by the file and never applied.
   *
   * So the sections that have nothing in them are left out entirely, and a
   * file with no routers at all is a file of comments.
   *
   * Likewise a whole section whose elements all failed to parse takes the
   * provider down: a `middlewares:` map next to `routers:` that has no
   * siblings is rejected ("middleware cannot be a standalone element") —
   * the same rule as routers, applied per section.
   */
  private render(
    routers: Record<string, unknown>,
    middlewares: Record<string, unknown>,
    services: Record<string, unknown>,
  ): string {
    const header = [
      '# Managed by the FIDScript platform — do not edit manually.',
      '#',
      "# The routers that publish a deployment's hosts: the default",
      "# {slug}.{platform} name AND its custom domains, plus the",
      '# legacy-hostname redirects (308) from the retired {slug}.apps.',
      "# format to {slug}.{platformDomain}. Legacy containers also carry",
      "# Docker-provider label routers on the same hosts; the file router's",
      "# priority 100 is what wins them — and it is the mechanism a",
      "# blue-green flip moves: the promoted candidate runs unlabelled, so",
      "# this file is the only thing that ever routes it.",
    ];

    const routerNames = Object.keys(routers);
    const middlewareNames = Object.keys(middlewares);
    const serviceNames = Object.keys(services);
    if (routerNames.length === 0 && middlewareNames.length === 0 && serviceNames.length === 0) {
      return [...header, '# Nothing to publish right now.'].join('\n') + '\n';
    }

    const lines: string[] = [...header, 'http:'];
    if (routerNames.length > 0) {
      lines.push('  routers:');
      for (const [name, body] of Object.entries(routers)) {
        lines.push(`    ${name}:`);
        for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
          lines.push(`      ${k}: ${this.scalar(v)}`);
        }
      }
    }
    if (middlewareNames.length > 0) {
      lines.push('  middlewares:');
      for (const [name, body] of Object.entries(middlewares)) {
        lines.push(`    ${name}:`);
        const mw = body as Record<string, unknown>;
        for (const [k, v] of Object.entries(mw)) {
          lines.push(`      ${k}:`);
          for (const [rk, rv] of Object.entries(v as Record<string, unknown>)) {
            lines.push(`        ${rk}: ${this.scalar(rv)}`);
          }
        }
      }
    }
    if (serviceNames.length > 0) {
      lines.push('  services:');
      for (const [name, body] of Object.entries(services)) {
        lines.push(`    ${name}:`);
        const service = body as Record<string, unknown>;
        if (service.loadBalancer) {
          lines.push('      loadBalancer:');
          lines.push('        servers:');
          for (const server of (service.loadBalancer as { servers: Array<{ url: string }> }).servers) {
            lines.push(`          - url: "${server.url}"`);
          }
        }
      }
    }
    return lines.join('\n') + '\n';
  }

  /** Renders a scalar as YAML. Strings are quoted; everything else is not. */
  private scalar(value: unknown): string {
    if (typeof value === 'string') return JSON.stringify(value);
    if (Array.isArray(value))
      return `[${value.map((v) => this.scalar(v)).join(', ')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.entries(value as Record<string, unknown>)
        .map(([k, v]) => `${k}: ${this.scalar(v)}`)
        .join(', ')}}`;
    }
    return String(value);
  }
}
