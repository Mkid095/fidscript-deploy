import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentProfile, RuntimeEnv } from '../types/deployment-profile';

@Injectable()
export class DockerBuildArgsService {
  private readonly APP_NETWORK = 'fidscript-app';
  /**
   * The platform's own ceilings, when a project has not set its own. The
   * host runs the platform and every project on it, so nothing a project
   * runs may take the machine down with it; these are the floor of safety,
   * and a project may only claim more, never "no ceiling".
   */
  private static readonly DEFAULT_MEMORY_MB = 512;
  private static readonly DEFAULT_CPU_MILLICPU = 1000;
  /** The most a single project's container may ever claim. */
  private static readonly MAX_MEMORY_MB = 8192;
  private static readonly MAX_CPU_MILLICPU = 8000;

  constructor(private config: ConfigService) {}

  buildRunArgs(opts: {
    imageTag: string;
    containerName: string;
    projectSlug: string;
    envVars: RuntimeEnv[];
    profile: DeploymentProfile;
    domain: string;
    /**
     * When set, the host is covered by the platform's wildcard
     * certificate (a `{slug}.{PLATFORM_DOMAIN}` first-level name, served
     * by Traefik's websecure `defaultCertificate`). The router then
     * declares `tls=true` WITHOUT a resolver, instead of pointing at the
     * per-domain ACME resolvers — a DNS-01/HTTP-01 issuance for a
     * first-level name is exactly the race the wildcard removes.
     */
    wildcardDomain?: boolean;
    /**
     * The port the application actually listens on. Falls back to the
     * profile's default when the build provider could not tell us.
     */
    port?: number;
    /** The project's own memory ceiling, in MB. Absent: the platform default. */
    memoryLimitMb?: number;
    /** The project's own CPU ceiling, in millicpus. Absent: the platform default. */
    cpuLimitMillicpu?: number;
    /**
     * Blue-green: when false the container carries NO Traefik router
     * labels at all — no `traefik.enable`, no router, no service. With
     * `exposedByDefault: false` on the Docker provider an unlabelled
     * container is simply invisible to the edge, so the candidate runs
     * next to production on the same host without a second router
     * claiming the same hostname (two same-host routers tie-break
     * arbitrarily; that is the flap blue-green exists to remove). The
     * traffic flip happens in the file provider instead, one atomic
     * write.
     */
    exposeRoute?: boolean;
    /**
     * The container's role in the project's versions, as a label the
     * reclamation tooling can read: `candidate` (a blue-green candidate,
     * unrouted, awaiting verification and promotion) or `production`
     * (the routed answer, including a rolled-back version). Drained
     * predecessors keep their label; their `Deployment.retiredAt` is
     * what decides when the GC may take them.
     */
    role?: 'candidate' | 'production';
  }): string[] {
    const { imageTag, containerName, envVars, profile, domain } = opts;
    const port = opts.port ?? profile.defaultPort;
    // First element is the `docker` subcommand; the caller spawns `docker`
    // directly with execFileSync (no shell) so Traefik labels and env values
    // pass through verbatim. Do NOT join into a string + sh.
    const memoryMb = this.clamp(opts.memoryLimitMb, DockerBuildArgsService.DEFAULT_MEMORY_MB, DockerBuildArgsService.MAX_MEMORY_MB);
    const cpuMillicpu = this.clamp(opts.cpuLimitMillicpu, DockerBuildArgsService.DEFAULT_CPU_MILLICPU, DockerBuildArgsService.MAX_CPU_MILLICPU);
    const args = [
      'run', '--name', containerName, '--restart', 'unless-stopped',
      // Marks this as a platform-managed deployment so reclamation tooling
      // (the space GC, any manual sweep) can tell it apart from the
      // platform's own infra containers, which carry no such label and are
      // never within reach of a sweep.
      '--label', 'fidscript.deployment=true',
      // Which of the project's versions this container IS: a candidate is
      // unrouted and awaiting a flip, production is the routed answer.
      // Drained predecessors keep their label — their Deployment.retiredAt
      // is what decides when the GC may take them.
      '--label', `fidscript.role=${opts.role ?? 'production'}`,
      '--security-opt', 'no-new-privileges', '--read-only',
      '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
      '--tmpfs', '/storage:rw,noexec,nosuid,size=128m',
      '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`,
      '--cpus', String(DockerBuildArgsService.millicpuToCpus(cpuMillicpu)),
      '--network', this.APP_NETWORK,
    ];
    for (const { key, value } of envVars) args.push('-e', `${key}=${value}`);
    if (!profile.requiresPort) { args.push('--detach', imageTag); return args; }
    args.push('-e', `PORT=${port}`);
    // A candidate (exposeRoute: false) starts INVISIBLE to the edge: no
    // router labels at all, so production's router is the only one on the
    // host until the flip rewrites the file provider.
    if (profile.requiresRoute && opts.exposeRoute !== false) {
      args.push(
        '-l', 'traefik.enable=true',
        '-l', `traefik.http.routers.${containerName}.rule=Host(\`${domain}\`)`,
        '-l', `traefik.http.routers.${containerName}.entrypoints=websecure`,
        '-l', `traefik.http.routers.${containerName}.tls=true`,
        // Priority 100: on the platform's own first-level zone the
        // `*.fidscript.com` catch-all is a HostRegexp router, and at an
        // implicit tie its rule complexity wins — an un-prioritised label
        // router on `{slug}.fidscript.com` answers 404 (via the API edge)
        // instead of the app. 100 also keeps the label router
        // deterministic against a draining predecessor (the file router
        // of the promoted version sits at 101 and wins outright).
        '-l', `traefik.http.routers.${containerName}.priority=100`,
      );
      // A wildcard-covered host (first-level `{slug}.{PLATFORM_DOMAIN}`) is
      // answered by the websecure entrypoint's defaultCertificate, so the
      // router carries NO resolver — a per-host ACME issuance is the exact
      // race the wildcard removes. Custom domains keep their own resolver.
      if (!opts.wildcardDomain) {
        // The router needs a certificate resolver. Without one, Traefik serves
        // its own default certificate: the application was up and healthy, and
        // every browser refused the hostname.
        const resolver = this.config.get<string>('TRAEFIK_CERT_RESOLVER', 'letsencrypt-dns');
        args.push('-l', `traefik.http.routers.${containerName}.tls.certresolver=${resolver}`);
      }
      args.push(
        '-l', `traefik.http.services.${containerName}.loadbalancer.server.port=${port}`,
        '-l', `traefik.docker.network=${this.APP_NETWORK}`,
      );
    }
    args.push('--detach', imageTag);
    return args;
  }

  /**
   * A value a person chose, clamped into the platform's safe band; a value
   * that is not a finite number falls back to the default. The band is the
   * whole point: a project may claim more than the default, but never "no
   * ceiling", and never more than the band's top.
   */
  private clamp(value: number | undefined, fallback: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(Math.max(Math.round(value), 1), max);
  }

  /** Millicpus into the `--cpus` form: 1000 → "1", 500 → "0.5", 1500 → "1.5". */
  private static millicpuToCpus(millicpu: number): string {
    const cores = millicpu / 1000;
    return Number.isInteger(cores) ? String(cores) : cores.toFixed(3).replace(/\.?0+$/, '');
  }
}
