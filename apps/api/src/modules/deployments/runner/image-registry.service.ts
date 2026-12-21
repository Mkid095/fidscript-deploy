import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect } from 'net';
import * as dns from 'dns';
import * as fs from 'fs';
import { ShellRunnerService } from './shell-runner.service';

/**
 * The add-on's registry, by the name its container has on the platform's
 * own network. It is the default because the add-on is the only thing that
 * provides one — an override exists for a registry somewhere else.
 */
const DEFAULT_REGISTRY_URL = 'fidscript_registry:5000';

/**
 * What a build's push to the registry meant, in the platform's own words.
 *
 * The three answers a "did it reach the registry?" question can have:
 *  - `pushed`  — the image is stored durably; a daemon prune cannot lose it.
 *  - `skipped` — there is no registry on this platform, so the image is
 *    local-only BY DESIGN. Not a fault, but a row that says "success"
 *    without this word would hide that the image is not durable.
 *  - `failed`  — a registry is there and reachable, but the push did not
 *    complete. A durability failure that now stops the deployment
 *    (see BuildRunnerService) and says why, instead of reporting success
 *    over an image nobody stored.
 */
export interface RegistryPushResult {
  status: 'pushed' | 'skipped' | 'failed';
  /** The registry-qualified tag, when pushed. */
  tag?: string;
  /** Why, when it is not a plain success: the missing secret, the error. */
  reason?: string;
}

/**
 * Read a secret the platform may have wired either as a plain env var or
 * as the Docker `*_FILE` secret convention (a `NAME_FILE` variable naming
 * the file that holds `NAME`).
 *
 * The API's entrypoint materializes most `*_FILE` vars into real env vars,
 * but it only materializes a file it can SEE at boot: a file that appears
 * later — or one whose no-extension twin is missing — stays a path. A
 * service that read only the direct env therefore saw "the secret is not
 * set" even though the file sat on disk. Reading both halves is the fix;
 * the file is the more durable half, because the env var is only a copy
 * of it.
 */
function readSecret(config: ConfigService, name: string): string | null {
  const direct = config.get<string>(name)?.trim();
  if (direct) return direct;
  const file = config.get<string>(`${name}_FILE`)?.trim();
  if (file) {
    try {
      return fs.readFileSync(file, 'utf8').trim() || null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The platform's image registry.
 *
 * A built image lives in the host's Docker daemon and nowhere else. If the
 * daemon's storage is pruned — and `docker system prune` is a thing people
 * run — the image is gone, and a deployment cannot be rolled back to it. The
 * `app-runtime` add-on provides a registry for exactly this: a copy that
 * survives the build host.
 *
 * The registry is OPTIONAL: without one, the deployment engine records the
 * push as SKIPPED (the image is local-only, by design) and behaves as it
 * always has: build, run, forget. With one, the image is also pushed, so
 * it is stored durably and can be pulled by another node.
 *
 * What is NOT optional, once a registry is reachable: that the push's
 * outcome is recorded and said out loud. A "success" that never produced
 * the durable image is the gap that bites later — a rollback or a second
 * node pulls a tag that exists nowhere.
 */
@Injectable()
export class ImageRegistryService {
  private readonly logger = new Logger(ImageRegistryService.name);
  /** Whether we have logged in to the registry in this process. */
  private loggedIn = false;

  constructor(
    private configService: ConfigService,
    private shell: ShellRunnerService,
  ) {}

  /**
   * The registry's address, e.g. `fidscript_registry:5000`.
   *
   * This is the address the PLATFORM uses — the api container reaches it by
   * name, because it is on the platform's own docker network and the
   * network's DNS answers for it. The docker commands, below, do not go
   * through this address: they run in the daemon's own name resolution,
   * which does not see container names, and get the resolved form instead.
   */
  get registryUrl(): string {
    const url = this.configService.get<string>('APP_RUNTIME_REGISTRY_URL', '').trim();
    return url || DEFAULT_REGISTRY_URL;
  }

  /**
   * The registry's address for the docker CLI: `host:port`, with `host`
   * resolved to an IP.
   *
   * The docker CLI is not a container — it talks to the host's daemon,
   * and the daemon resolves registry addresses through the host's
   * resolver, which does not know the platform's container names. `login`
   * and `push` would fail with "server misbehaving" on a name the daemon
   * cannot look up, even though the registry is right there on the
   * platform's network. The api container resolves the name (its resolver
   * is the network's DNS) and the CLI gets the IP: stable for the
   * lifetime of the registry container, and covered by the platform's
   * `insecure-registries` subnet entries, which are written in IPs
   * precisely because they are.
   *
   * An override `APP_RUNTIME_REGISTRY_URL` that already names an IP or a
   * public host is used as-is; only a name that does not resolve is left
   * alone, because it may be one the daemon's host can reach that this
   * container cannot — a failed push will say so.
   */
  private resolveRegistryAddress(): Promise<string> {
    const [host, port] = this.registryUrl.split(':');
    const portPart = port ? `:${port}` : '';
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return dns.promises.lookup(host, { all: true }).then(
        (addrs) => (addrs[0] ? `${addrs[0].address}${portPart}` : this.registryUrl),
        () => this.registryUrl,
      );
    }
    return Promise.resolve(this.registryUrl);
  }

  /**
   * The registry password, read the platform's way: the env var, or the
   * file it names. Null when neither is there — which the caller turns
   * into an explicit failure, never a silent skip.
   */
  private registryPassword(): string | null {
    return readSecret(this.configService, 'APP_RUNTIME_REGISTRY_PASSWORD');
  }

  /**
   * Whether a registry is there to push to.
   *
   * The address is not the test — the add-on may simply not be installed.
   * This asks the registry itself, so a platform without one is not left
   * failing a login on every build.
   */
  async isAvailable(): Promise<boolean> {
    const [host, port] = this.registryUrl.split(':');
    return new Promise((resolve) => {
      const socket = connect({ host, port: Number(port ?? 5000) });
      const finish = (result: boolean) => {
        socket.destroy();
        resolve(result);
      };
      socket.setTimeout(2000);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
    });
  }

  /**
   * Push a built image to the registry, and say what happened.
   *
   * Returns the typed outcome instead of throwing: the caller records it
   * on the release row, and it is the difference between "the image is
   * durable" and "it isn't, and here is why".
   *
   *  - `pushed`  — the tag is in the registry.
   *  - `skipped` — no registry is reachable on this platform.
   *  - `failed`  — a registry is reachable but the push did not complete,
   *    including the case that used to throw: the credential is missing.
   *    A missing credential against a registry that is there is a
   *    misconfiguration the platform should say out loud, not a reason
   *    to quietly stop storing images.
   */
  async publish(localImageTag: string): Promise<RegistryPushResult> {
    const registry = this.registryUrl;
    if (!(await this.isAvailable())) {
      this.logger.log('[registry] No registry is reachable — the image stays local.');
      return {
        status: 'skipped',
        reason: 'No registry is installed on this platform — the image is local-only.',
      };
    }

    // The address the docker CLI sees: the registry's IP, not its name.
    const remote = await this.resolveRegistryAddress();

    const password = this.registryPassword();
    if (!password) {
      // The registry is there and will be asked for a credential. The
      // credential is not. This used to throw into a catch that logged a
      // warning and moved on, which is how a "success" with no durable
      // image got to report as one. Now it is an outcome, and the
      // outcome stops the deployment.
      this.logger.error(
        `[registry] Registry ${registry} is reachable but no credential is set — ` +
          'check APP_RUNTIME_REGISTRY_PASSWORD (or the file its ' +
          '_FILE sibling names) in the api container',
      );
      return {
        status: 'failed',
        reason:
          'The registry is reachable but no credential is configured for it — ' +
          'check the app-runtime add-on secret (APP_RUNTIME_REGISTRY_PASSWORD / its _FILE sibling).',
      };
    }

    const remoteTag = `${remote}/${localImageTag}`;
    try {
      await this.login(password, remote);
      await this.shell.runStreaming(
        `docker tag "${localImageTag}" "${remoteTag}" && docker push "${remoteTag}"`,
        (line) => this.logger.log(`[registry] ${line}`),
        { timeout: 300_000 },
      );
      this.logger.log(`[registry] Pushed ${remoteTag}`);
      return { status: 'pushed', tag: remoteTag };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`[registry] Push failed: ${msg}`);
      return { status: 'failed', reason: msg };
    }
  }

  /**
   * The Basic auth header for the registry's own HTTP API (catalog, tags,
   * tag deletion). The push uses `docker login`; these management calls
   * speak to the registry directly and carry the credential inline.
   */
  private authHeaders(): Record<string, string> {
    const username = this.configService.get<string>('APP_RUNTIME_REGISTRY_USERNAME', 'admin');
    const password = this.registryPassword() ?? '';
    return { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` };
  }

  /** The registry's HTTP API root, e.g. `http://fidscript_registry:5000/v2`. */
  private apiBase(): string {
    return `http://${this.registryUrl}/v2`;
  }

  /**
   * Every repository the registry holds, e.g. `['fidscript/soostori-e1f845c4']`.
   * Throws when the registry is reachable but the call is refused — the caller
   * treats that as "nothing could be cleaned", not a crash.
   */
  async catalog(): Promise<string[]> {
    const res = await fetch(`${this.apiBase()}/_catalog`, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`registry catalog returned HTTP ${res.status}`);
    const body = (await res.json()) as { repositories?: string[] };
    return body.repositories ?? [];
  }

  /** The tags of one repository, e.g. `['mxq0xwys-omrt']`. */
  async listTags(repo: string): Promise<string[]> {
    const res = await fetch(`${this.apiBase()}/${repo}/tags/list`, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`registry tags for ${repo} returned HTTP ${res.status}`);
    const body = (await res.json()) as { tags?: string[] | null };
    return body.tags ?? [];
  }

  /**
   * Delete one tag. The tag's manifest goes with it; the shared layer blobs
   * it pointed at stay on disk until `reclaimStale()` reclaims the orphans.
   * Returns false (instead of throwing) when the tag was already gone.
   */
  async deleteTag(repo: string, tag: string): Promise<boolean> {
    const res = await fetch(
      `${this.apiBase()}/${repo}/tags/${encodeURIComponent(tag)}`,
      { method: 'DELETE', headers: this.authHeaders(), signal: AbortSignal.timeout(30_000) },
    );
    if (res.status === 404) return false; // already deleted
    if (!res.ok) throw new Error(`delete tag ${repo}:${tag} returned HTTP ${res.status}`);
    return true;
  }

  /**
   * Reclaim the disk held by stale builds.
   *
   * The registry's own tag-delete HTTP route is not reliable across
   * `registry:2` builds (it 404s on some, works on others), so this goes
   * straight at the storage instead: take the registry down, drop each stale
   * tag's directory from its volume, and let `garbage-collect --delete-untagged`
   * free the manifests and layer blobs nothing references anymore. This is the
   * same move the operator did by hand when the volume grew to 11GB — now it
   * happens on its own.
   *
   * The registry must be stopped while its volume is rewritten, so this takes
   * the container down and back up around the one-shot GC. A few seconds of
   * downtime — acceptable because nothing on this platform pulls from the
   * registry; it is a durability mirror, not a distribution source. The caller
   * only invokes this when no build is in flight, so a push is never cut in
   * half. The container / volume / image names are configurable so the add-on
   * can live under different names on another install; they default to this
   * platform's own. A failure here is non-fatal — the tags just wait for the
   * next pass, and the registry is always brought back up in the `finally`.
   */
  async reclaimStale(stalePairs: Array<{ repo: string; tag: string }>, onLine: (line: string) => void): Promise<boolean> {
    if (stalePairs.length === 0) return true;
    const container = this.configService.get<string>('APP_RUNTIME_REGISTRY_CONTAINER', 'fidscript_registry');
    const volume = this.configService.get<string>('APP_RUNTIME_REGISTRY_VOLUME', 'fidscript_registry_data');
    const image = this.configService.get<string>('APP_RUNTIME_REGISTRY_IMAGE', 'registry:2');

    // Pass the stale `repo:tag` tokens in as one env var; the one-shot drops
    // each tag's storage directory, then runs the registry's own GC to free
    // the now-untagged manifests and their orphaned layer blobs.
    //
    // The tag index lives in different places by `registry:2` build — older
    // ones use `repositories/<repo>/_tags/<tag>`, current ones use
    // `repositories/<repo>/_manifests/tags/<tag>`. Dropping both is a
    // no-op where one does not exist, so this works across layouts.
    const pairs = stalePairs.map((p) => `${p.repo}:${p.tag}`).join(' ');
    const base = '/var/lib/registry/docker/registry/v2/repositories';
    const rmLoop =
      `set -e; for rt in $STALE_PAIRS; do repo="\${rt%%:*}"; tag="\${rt#*:}"; ` +
      `rm -rf "${base}/$repo/_tags/$tag" "${base}/$repo/_manifests/tags/$tag"; ` +
      `done; registry garbage-collect /etc/docker/registry/config.yml --delete-untagged`;

    try {
      await this.shell.runStreaming(`docker stop "${container}"`, onLine, { timeout: 60_000 });
      let ok = false;
      try {
        await this.shell.runStreaming(
          `docker run --rm -e STALE_PAIRS="${pairs}" -v "${volume}:/var/lib/registry" "${image}" sh -c '${rmLoop}'`,
          onLine,
          { timeout: 300_000 },
        );
        ok = true;
      } catch (err) {
        onLine(`[registry-gc] storage reclaim reported: ${err instanceof Error ? err.message : String(err)}`);
      }
      return ok;
    } finally {
      // The registry must come back no matter what happened above: it is a
      // platform service, and leaving it stopped would break every future push.
      try {
        await this.shell.runStreaming(`docker start "${container}"`, onLine, { timeout: 60_000 });
      } catch (err) {
        this.logger.error(
          `[registry] FAILED to restart ${container} after reclaim — start it manually: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * Authenticate to the registry.
   *
   * The password never appears in a command line: it goes in on stdin.
   * The address is the daemon-facing one — see `resolveRegistryAddress`.
   */
  private async login(password: string, registry: string): Promise<void> {
    if (this.loggedIn) return;

    const username = this.configService.get<string>('APP_RUNTIME_REGISTRY_USERNAME', 'admin');

    await this.shell.runStreaming(
      `printf '%s' "${password.replace(/"/g, '\\"')}" | docker login --username "${username}" --password-stdin "${registry}"`,
      (line) => this.logger.log(`[registry] ${line}`),
      { timeout: 60_000 },
    );
    this.loggedIn = true;
  }
}
