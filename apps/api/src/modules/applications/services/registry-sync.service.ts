import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Inject,
} from '@nestjs/common';
import semver from 'semver';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { PlatformMailService } from '@/modules/email/platform-mail.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { RegistryCatalogueService } from './registry-catalogue.service';
import { RegistryProvider } from './registry-provider/registry-provider';
import { VerdaccioRegistryProvider } from './registry-provider/verdaccio.provider';

const SYNC_INTERVAL_MS = 15 * 60 * 1000;

/**
 * The registry's pulse, watched for the projects that care about it.
 *
 * Every so often the platform re-reads what the registry holds and
 * compares it with what it last knew. The differences are the events:
 * a package that appeared under a connected account is a NEW_PACKAGE
 * notice; a new version of a package a project chose is a NEW_VERSION
 * notice, answered by the project's update policy.
 *
 * What this service never does:
 *   - assign anything. A notice is a question, and only the project's
 *     person answers it;
 *   - deploy anything. A policy that applies an update moves the
 *     assignment; the update ships with the next ordinary deployment —
 *     an update never starts a production deploy by itself;
 *   - repeat itself. One notice per (project, package, kind, version),
 *     and a dismissed or ignored package stays quiet for that project.
 */
@Injectable()
export class RegistrySyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RegistrySyncService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private syncing = false;

  constructor(
    private prisma: PrismaService,
    private events: EventService,
    private mail: PlatformMailService,
    private crypto: CryptoService,
    private catalogue: RegistryCatalogueService,
    @Inject(VerdaccioRegistryProvider) private provider: RegistryProvider,
  ) {}

  onModuleInit() {
    this.timer = setInterval(
      () => {
        this.runCycle().catch((err) =>
          this.logger.error(
            `Registry sync cycle failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      },
      SYNC_INTERVAL_MS,
    );
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** One whole read-and-compare, across every connected project. */
  async runCycle(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      // A cycle that finds an empty cache is the first one: it seeds the
      // cache, it does not ring the bell. Every package in the registry
      // would otherwise read as "new" at once, and a first read is not a
      // publication.
      const firstRun =
        (await this.prisma.registryPackageSnapshot.count()) === 0;
      if (firstRun) {
        this.logger.log('Registry sync: first read — seeding the catalogue cache, no notices');
      }

      const connections = await this.prisma.projectRegistryConnection.findMany({
        where: { state: { not: 'DISCONNECTED' } },
        include: { account: true },
      });

      for (const connection of connections) {
        try {
          await this.syncConnection(connection, firstRun || this.seedForConnection(connection));
        } catch (err) {
          this.logger.error(
            `Registry sync for project ${connection.projectId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      this.syncing = false;
    }
  }

  /** The registry as one account sees it — the account's own visibility. */
  private async readAs(connection: {
    account: { name: string; credentialEnc: string };
  }): Promise<{ reachable: boolean; packages: Array<{ name: string; version: string; description?: string }> }> {
    let token: string | undefined;
    let password: string | undefined;
    try {
      password = this.crypto.decrypt(connection.account.credentialEnc);
    } catch {
      password = undefined;
    }
    if (password) {
      const result = await this.provider.provision(connection.account.name, password, true);
      if (result.ok && result.token) token = result.token;
    }
    // The registry's own list, as the account: its closed scopes included,
    // and only the registry's scoped holdings — the public mirror is not
    // the catalogue a project's registry is for.
    const read = await this.catalogue.readAll(token);
    return read;
  }

  private async syncConnection(
    connection: {
      id: string;
      projectId: string;
      updatePolicy: string;
      notifyEmail: string | null;
      account: { id: string; name: string; email: string | null; credentialEnc: string };
    },
    seedOnly: boolean,
  ) {
    const { projectId, account } = connection;

    const read = await this.readAs(connection);
    if (!read.reachable) {
      // The registry did not answer: nothing is new, and nothing is
      // reported. The connection says what it last verified.
      await this.prisma.projectRegistryConnection.update({
        where: { id: connection.id },
        data: { state: 'UNREACHABLE' },
      });
      return;
    }

    const seen = new Map(read.packages.map((p) => [p.name, p]));
    const known = new Map(
      (await this.prisma.registryPackageSnapshot.findMany()).map((row) => [row.packageName, row]),
    );

    for (const entry of seen.values()) {
      const previous = known.get(entry.name);
      if (
        previous &&
        previous.latestVersion === entry.version &&
        previous.description === entry.description
      ) {
        continue;
      }
      if (previous) {
        await this.prisma.registryPackageSnapshot.update({
          where: { packageName: entry.name },
          data: {
            latestVersion: entry.version,
            description: entry.description ?? null,
            lastCheckedAt: new Date(),
          },
        });
      } else {
        await this.prisma.registryPackageSnapshot.create({
          data: {
            packageName: entry.name,
            scope: entry.name.startsWith('@')
              ? entry.name.slice(0, entry.name.indexOf('/'))
              : null,
            latestVersion: entry.version === '—' ? null : entry.version,
            description: entry.description ?? null,
          },
        });
        // A package appeared that the registry did not have before: the
        // projects connected to this account are told about it, unless
        // they already chose it or already said no to it. The very first
        // read of the registry seeds the cache and tells no one: a first
        // read is not a publication.
        if (!seedOnly) {
          await this.newPackageNotices(projectId, connection, entry, account.name);
        }
      }
    }

    await this.prisma.projectRegistryConnection.update({
      where: { id: connection.id },
      data: {
        state: 'CATALOG_SYNCED',
        lastCatalogueSyncAt: new Date(),
      },
    });

    // The versions of the packages this project chose, against what the
    // registry now reports.
    await this.versionNotices(projectId, connection, seen, account.name);
  }

  /**
   * The first authenticated read of a connection is a seed for that
   * connection: its account's closed scopes light up in the cache, and
   * none of them is "new" — the account has had them all along.
   */
  private seedForConnection(connection: { lastCatalogueSyncAt: Date | null }): boolean {
    return connection.lastCatalogueSyncAt === null;
  }

  /** A new package under a connected account — a question, not an act. */
  private async newPackageNotices(
    projectId: string,
    connection: { id: string; account: { id: string; name: string } },
    entry: { name: string; version: string; description?: string },
    accountName: string,
  ) {
    const assignment = await this.prisma.projectPackageAssignment.findUnique({
      where: { projectId_packageName: { projectId, packageName: entry.name } },
    });
    if (assignment) return; // already chosen: not "new" for this project

    // findFirst, not the composite unique: a new-package notice may carry
    // no version, and the composite-unique input will not type one there.
    const remembered = await this.prisma.packageNotice.findFirst({
      where: {
        projectId,
        packageName: entry.name,
        kind: 'NEW_PACKAGE',
        version: entry.version === '—' ? null : entry.version,
      },
    });
    if (remembered) return; // dismissed or ignored before: it stays quiet

    const notice = await this.prisma.packageNotice.create({
      data: {
        projectId,
        registryAccountId: connection.account.id,
        packageName: entry.name,
        kind: 'NEW_PACKAGE',
        version: entry.version === '—' ? undefined : entry.version,
        state: 'PENDING',
        detail: {
          description: entry.description ?? null,
          account: accountName,
        },
      },
    });
    this.events.emit(
      'registry.package.new',
      projectId,
      { packageName: entry.name, version: entry.version, account: accountName },
      { resourceType: 'packageNotice', resourceId: notice.id },
    );
    this.logger.log(`New package ${entry.name} noticed for project ${projectId} (account ${accountName})`);
  }

  /** A newer version of a chosen package, answered by the project's policy. */
  private async versionNotices(
    projectId: string,
    connection: {
      id: string;
      updatePolicy: string;
      notifyEmail: string | null;
      account: { id: string; name: string; email: string | null };
    },
    seen: Map<string, { name: string; version: string; description?: string }>,
    accountName: string,
  ) {
    const assignments = await this.prisma.projectPackageAssignment.findMany({
      where: { projectId },
    });

    for (const assignment of assignments) {
      const entry = seen.get(assignment.packageName);
      const latest = entry ? (entry.version === '—' ? null : entry.version) : null;
      if (!latest) continue;

      // The registry moved on and the project's view did not: record it,
      // and let the policy say what happens next.
      if (assignment.latestVersion !== latest) {
        const compatible =
          !!assignment.latestVersion &&
          !!assignment.installedVersion &&
          semver.major(latest) === semver.major(assignment.installedVersion);

        // The policy's own words. Auto-compatible applies only compatible
        // moves: the assignment's target moves to the newer version now,
        // and the next ordinary build carries it — no approval, no
        // deployment. Everything else waits for the person, and says so.
        const autoApplied =
          connection.updatePolicy === 'AUTO_COMPAT' && compatible;

        await this.prisma.projectPackageAssignment.update({
          where: { id: assignment.id },
          data: {
            latestVersion: latest,
            desiredVersionRange: autoApplied
              ? latest
              : assignment.desiredVersionRange,
            syncState: autoApplied ? 'UP_TO_DATE' : 'UPDATE_AVAILABLE',
            lastError: null,
          },
        });

        if (autoApplied) {
          this.logger.log(
            `Auto-compatible update: ${assignment.packageName} → ${latest} for project ${projectId} (ships with the next build)`,
          );
        }

        const remembered = await this.prisma.packageNotice.findUnique({
          where: {
            projectId_packageName_kind_version: {
              projectId,
              packageName: assignment.packageName,
              kind: 'NEW_VERSION',
              version: latest,
            },
          },
        });
        if (remembered) continue;

        const notice = await this.prisma.packageNotice.create({
          data: {
            projectId,
            registryAccountId: connection.account.id,
            packageName: assignment.packageName,
            kind: 'NEW_VERSION',
            version: latest,
            state: 'PENDING',
            detail: {
              from: assignment.latestVersion ?? null,
              account: accountName,
              policy: connection.updatePolicy,
              compatible,
              autoApplied,
            },
          },
        });

        this.events.emit(
          'registry.package.version_published',
          projectId,
          {
            packageName: assignment.packageName,
            version: latest,
            policy: connection.updatePolicy,
            autoApplied,
          },
          { resourceType: 'packageNotice', resourceId: notice.id },
        );

        // The policy's own words: notify emails the recipient; the others
        // only leave the notice where the project can read it.
        if (connection.updatePolicy === 'NOTIFY' && !autoApplied) {
          const to = connection.notifyEmail ?? connection.account.email;
          if (to) {
            await this.mail
              .send({
                to,
                subject: `A new version of ${assignment.packageName} is available`,
                text:
                  `Fidscript noticed that ${assignment.packageName} moved to ${latest} ` +
                  `in the registry account ${accountName}.\n` +
                  `Nothing changed: when you approve it on the project's Packages screen, ` +
                  `it ships with the next deployment you start.\n` +
                  `— the Fidscript platform`,
              })
              .catch((err) =>
                this.logger.warn(
                  `Could not email the update notice: ${err instanceof Error ? err.message : String(err)}`,
                ),
              );
          }
        }
      }
    }
  }
}
