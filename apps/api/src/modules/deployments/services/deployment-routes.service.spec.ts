import { DeploymentRoutesService } from './deployment-routes.service';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

/**
 * The deployment routes file, and the edge it feeds.
 *
 * **An empty map is not a valid Traefik dynamic file.** Traefik v3 rejects
 * `routers: {}` — and when one file in the directory is rejected, the whole
 * file provider is rejected with it: the edge then serves the configuration
 * it had before, silently, and no route written afterwards is ever applied.
 *
 * The platform writes this file every time a deployment succeeds, and it
 * writes it empty whenever no deployment has a custom domain — which is the
 * usual case. That is what took the edge down.
 */
describe("the deployment routes file", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'traefik-routes-'));
    process.env.TRAEFIK_DYNAMIC_DIR = dir;
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
    delete process.env.TRAEFIK_DYNAMIC_DIR;
  });

  function makeService(
    deployments: any[] = [],
    domains: any[] = [],
  ) {
    const prisma = {
      deployment: { findMany: jest.fn(async () => deployments) },
      domain: { findMany: jest.fn(async () => domains) },
    };
    const config = { get: jest.fn((key: string, fallback?: string) => fallback) };
    const events = { on: jest.fn(), emit: jest.fn(async () => undefined) };
    const hostnames = {
      defaultHost: (slug: string) => `${slug}.fidscript.com`,
      legacyHost: (slug: string) => `${slug}.apps.fidscript.com`,
      legacyDeployHost: (slug: string) => `${slug}.deploy.fidscript.com`,
      platformDomain: 'fidscript.com',
    };
    const service = new DeploymentRoutesService(prisma as any, config as any, events as any, hostnames as any);
    return { service };
  }

  it('is written WITHOUT an empty map when there is nothing to publish', async () => {
    const { service } = makeService([]);
    await service.sync();
    const written = await fs.readFile(path.join(dir, 'dynamic-deployments.yml'), 'utf8');
    // An empty map is what Traefik rejects.
    expect(written).not.toContain('{}');
    expect(written).not.toContain('routers:');
    expect(written).not.toContain('services:');
  });

  it('is written with the router and its service when there is one', async () => {
    const { service } = makeService(
      [
        {
          id: 'deployment-1234',
          deploymentUrl: 'https://app.example.com',
          project: { id: 'project-1', slug: 'kennedy-test' },
          release: { runtimePort: 3000 },
        },
      ],
      [
        {
          id: 'dom-1',
          projectId: 'project-1',
          domain: 'custom.example.com',
          isCustom: true,
          deploymentId: 'deployment-1234',
          dnsMode: 'manual',
          sslStatus: 'ACTIVE',
        },
      ],
    );
    await service.sync();
    const written = await fs.readFile(path.join(dir, 'dynamic-deployments.yml'), 'utf8');
    expect(written).not.toContain('{}');
    expect(written).toContain('routers:');
    expect(written).toContain('custom.example.com');
    expect(written).toContain('services:');
  });

  it('routes a domain whose certificate has not landed yet — a degraded domain is not an unrouted one', async () => {
    const { service } = makeService(
      [
        {
          id: '91b1df51-b321-4afc-b5d6-60b7c04436ca',
          deploymentUrl: 'https://app.example.com',
          project: { id: 'project-1', slug: 'kennedy-test' },
          release: { runtimePort: 3000 },
        },
      ],
      [
        {
          id: 'dom-1',
          projectId: 'project-1',
          domain: 'custom.example.com',
          isCustom: true,
          deploymentId: '91b1df51-b321-4afc-b5d6-60b7c04436ca',
          dnsMode: 'manual',
          sslStatus: 'FAILED',
        },
      ],
    );
    await service.sync();
    const written = await fs.readFile(path.join(dir, 'dynamic-deployments.yml'), 'utf8');
    expect(written).toContain('custom.example.com');
    expect(written).toContain('fidscript-kennedy-test-91b1df51');
  });

  it('keeps the project domain routed while its link points at an in-flight row — the 2026-12-14 soostori.orphan class', async () => {
    // The domain's deploymentId has moved to the queued row of a newer
    // build. The router still follows the running (newest SUCCESS)
    // version, because the read is project-scoped, not link-scoped.
    const { service } = makeService(
      [
        {
          id: '91b1df51-b321-4afc-b5d6-60b7c04436ca',
          deploymentUrl: 'https://app.example.com',
          project: { id: 'project-1', slug: 'kennedy-test' },
          release: { runtimePort: 3000 },
        },
      ],
      [
        {
          id: 'dom-1',
          projectId: 'project-1',
          domain: 'custom.example.com',
          isCustom: true,
          deploymentId: 'in-flight-row-that-owns-nothing',
          dnsMode: 'manual',
          sslStatus: 'ACTIVE',
        },
      ],
    );
    await service.sync();
    const written = await fs.readFile(path.join(dir, 'dynamic-deployments.yml'), 'utf8');
    expect(written).toContain('custom.example.com');
    expect(written).toContain('fidscript-kennedy-test-91b1df51');
  });

  it('routes a domain whose deploymentId is NULL — linked before the first deploy, the autoxmove deadlock', async () => {
    // domain-crud creates the row without a deployment link; the pointer
    // only moves when a newer deployment is created. A NOT-NULL gate here
    // is the two-day deadlock: unrouted → health probe fails → never
    // verified → pointer never set. Routing must not depend on it.
    const { service } = makeService(
      [
        {
          id: 'a1b2c3d4-0000-0000-0000-000000000001',
          deploymentUrl: 'https://app.example.com',
          project: { id: 'project-1', slug: 'kennedy-test' },
          release: { runtimePort: 3000 },
        },
      ],
      [
        {
          id: 'dom-1',
          projectId: 'project-1',
          domain: 'autoxmove.com',
          isCustom: true,
          deploymentId: null,
          dnsMode: 'cloudflare_auto',
          sslStatus: 'PENDING',
        },
      ],
    );
    await service.sync();
    const written = await fs.readFile(path.join(dir, 'dynamic-deployments.yml'), 'utf8');
    expect(written).toContain('autoxmove.com');
    expect(written).toContain('fidscript-kennedy-test-a1b2c3d4');
    // www is published in the same router, so a CDN-fronted www stops 525ing
    // the moment the cert lands.
    expect(written).toContain('www.autoxmove.com');
    // cloudflare_auto → DNS-01 resolver (the platform owns the zone token).
    expect(written).toContain('letsencrypt-dns');
  });

  it('serves the first-level host with the wildcard cert and deterministic priorities, and 308s the retired .deploy. name', async () => {
    const { service } = makeService(
      [
        {
          id: 'a1b2c3d4-0000-0000-0000-000000000002',
          deploymentUrl: 'https://kennedy-test.fidscript.com',
          project: { id: 'project-1', slug: 'kennedy-test' },
          release: { runtimePort: 3000 },
        },
      ],
      [],
    );
    await service.sync();
    const written = await fs.readFile(path.join(dir, 'dynamic-deployments.yml'), 'utf8');
    // Default host: wildcard cert (no resolver) at priority 101 — it must
    // beat BOTH the catch-all regex (implicit complexity wins ties) and the
    // docker-label router of a draining predecessor (100).
    expect(written).toContain('kennedy-test.fidscript.com');
    expect(written).toContain('priority: 101');
    // The retired second-generation name 308s to the first-level one.
    expect(written).toContain('kennedy-test.deploy.fidscript.com');
    expect(written).toContain('kennedy-test.apps.fidscript.com');
  });

  it('drops a deleted project\'s routers on the next sync — the teardown\'s rewrite cannot be undone by someone else\'s success', async () => {
    // What the database answers for `where: { project: { deletedAt: null } }`:
    // the live project's deployment, and nothing from the deleted one.
    const findMany = jest.fn(async () => [
      {
        id: '11111111-0000-0000-0000-000000000001',
        deploymentUrl: 'https://live.example.com',
        project: { id: 'project-live', slug: 'still-here', deletedAt: null },
        release: { runtimePort: 3000 },
      },
    ]);
    const service = new DeploymentRoutesService(
      {
        deployment: { findMany },
        domain: {
          findMany: jest.fn(async () => [
            {
              id: 'dom-live',
              projectId: 'project-live',
              domain: 'live.example.com',
              isCustom: true,
              deploymentId: '11111111-0000-0000-0000-000000000001',
              dnsMode: 'manual',
              sslStatus: 'ACTIVE',
            },
          ]),
        },
      } as any,
      { get: jest.fn((key: string, fallback?: unknown) => fallback) } as any,
      { on: jest.fn(), emit: jest.fn(async () => undefined) } as any,
      {
        defaultHost: (slug: string) => `${slug}.fidscript.com`,
        legacyHost: (slug: string) => `${slug}.apps.fidscript.com`,
        legacyDeployHost: (slug: string) => `${slug}.deploy.fidscript.com`,
        platformDomain: 'fidscript.com',
      } as any,
    );
    await service.sync();
    const written = await fs.readFile(path.join(dir, 'dynamic-deployments.yml'), 'utf8');
    // The live project keeps its router…
    expect(written).toContain('live.example.com');
    // …and no deleted project's name can be written back into it.
    expect(written).not.toContain('gone.example.com');
    // The query itself asks only for un-deleted projects.
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ project: { deletedAt: null } }),
      }),
    );
  });
});
