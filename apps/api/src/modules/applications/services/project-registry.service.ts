import { Injectable, Inject, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { NotFoundException, UnauthorizedException, ConflictException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { EventService } from '@/modules/events/event.service';
import { RegistryCatalogueService } from './registry-catalogue.service';
import {
  RegistryProvider,
} from './registry-provider/registry-provider';
import { VerdaccioRegistryProvider } from './registry-provider/verdaccio.provider';
import {
  AssignPackageDto,
  ConnectRegistryDto,
} from '../dto/project-registry.dto';

/**
 * The registry, at project level.
 *
 * The registry (Verdaccio) is shared infrastructure: one registry, one
 * htpasswd, scope rules for everyone. What is NOT shared is the choice —
 * which of the registry's packages are *this* project's. That is the
 * assignment: an explicit, per-project list, and the only thing that ever
 * reaches a build.
 *
 * The three states the screen must keep apart:
 *   - a CONNECTED account: the credentials actually open the registry;
 *   - an ASSIGNED package: this project chose it, from any catalogue;
 *   - an INSTALLED package: the chosen version is what the running build
 *     carries. A connection is not a dependency, and a choice is not an
 *     install.
 *
 * What stays where:
 *   - the registry PASSWORD is platform state — generated here or handed
 *     over, encrypted, never returned in the clear;
 *   - the registry TOKEN is the thing that leaves: returned once, kept by
 *     the machine, re-mintable from the stored password;
 *   - the ASSIGNMENT is project state, and project state only: deleting
 *     it deletes the row. The package stays published, in the registry,
 *     for everyone else.
 */
@Injectable()
export class ProjectRegistryService {
  private readonly logger = new Logger(ProjectRegistryService.name);

  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    private config: ConfigService,
    private events: EventService,
    private catalogueService: RegistryCatalogueService,
    @Inject(VerdaccioRegistryProvider) private provider: RegistryProvider,
  ) {}

  /** The registry's public address — what a build and a machine talk to. */
  private registryUrl(): string {
    return this.provider.address().registryUrl;
  }

  /**
   * The address the platform itself talks to: the internal hostname when
   * the deployment gave one, the public edge otherwise.
   */
  private registryBase(): string {
    const internal = this.config.get<string>('REGISTRY_INTERNAL_URL', '').replace(/\/+$/, '');
    return internal || this.registryUrl();
  }

  /**
   * The registry username, resolved from what was given. The registry is a
   * username-and-password world: the name is what signs in. When it is not
   * typed, it falls back to the email's mapping (@ read as a dot). Neither
   * given, there is nothing to sign in as.
   */
  private resolveName(email: string | null, explicit?: string): string | null {
    const raw = (explicit ?? email ?? '').trim().toLowerCase();
    if (!raw) return null;
    // npm usernames may not carry @: the platform's convention is the dot.
    return raw.replace(/[^a-z0-9._-]/g, '.');
  }

  private async connectionOrThrow(
    projectId: string,
    connectionId: string,
  ) {
    const connection = await this.prisma.projectRegistryConnection.findFirst({
      where: { id: connectionId, projectId },
      include: { account: true },
    });
    if (!connection) throw new NotFoundException('No such registry connection on this project');
    return connection;
  }

  /**
   * Connect a registry account to the project, the two ways there are.
   *
   * The registry is a username-and-password world: the account's identity
   * is the *name* it signs in as, and the email — when given — is a
   * notice recipient, never a credential.
   *
   * `generate` — the platform makes the registry user, holds the password,
   * and mints the first token. The name is typed, or derived from the
   * email's mapping when only an email is given; when the registry already
   * knows that name and the platform does not manage it, the answer is a
   * 409 with the way out, never a guess.
   *
   * `connect` — the owner's existing account: the username and password are
   * checked against the registry, and only a sign-in the registry accepted
   * counts. A 401 means the password does not open that account; a 503
   * means the registry did not answer. Neither is a connection.
   *
   * Both return the token: the one secret the machine should keep, as the
   * project's FIDSCRIPT_REGISTRY_TOKEN.
   */
  async connect(projectId: string, dto: ConnectRegistryDto, actorId?: string) {
    const email = dto.email?.trim() || null;
    const name = this.resolveName(email, dto.name);
    if (!name) {
      throw new BadRequestException(
        'A registry username is needed — the registry signs in on it. Give the username, or an email to map one from.',
      );
    }

    if (dto.mode === 'generate') {
      return this.connectGenerated(projectId, email, name, actorId);
    }
    if (!dto.password) {
      throw new BadRequestException('Connecting an existing account needs its password');
    }
    return this.connectExisting(projectId, email, name, dto.password, actorId);
  }

  /** Generate: the platform makes the account and keeps the password. */
  private async connectGenerated(projectId: string, email: string | null, name: string, actorId?: string) {
    const held = await this.prisma.registryAccount.findUnique({ where: { name } });
    if (held) {
      // The platform already manages this name: the credentials it holds
      // open the account, so sign in with them and mint a fresh token.
      let password: string;
      try {
        password = this.crypto.decrypt(held.credentialEnc);
      } catch {
        throw new ServiceUnavailableException(
          'The stored credential for this registry account can no longer be read. Disconnect it and generate again.',
        );
      }
      const result = await this.provider.provision(name, password, true);
      if (!result.ok || !result.token) {
        throw this.registryDown(result.error ?? 'the sign-in did not answer');
      }
      return this.recordConnection(projectId, held, result.token, actorId);
    }

    const password = randomBytes(24).toString('base64url');
    const result = await this.provider.provision(name, password, false);
    if (result.alreadyRegistered) {
      throw new ConflictException(
        `The registry already has an account for ${name} that the platform does not manage. ` +
          'Use the "connect an existing account" path with its password, or generate a different one.',
      );
    }
    if (!result.ok || !result.token) {
      throw this.registryDown(result.error ?? 'the registry did not create the account');
    }

    const account = await this.prisma.registryAccount.create({
      data: {
        name,
        email,
        source: 'GENERATED',
        credentialEnc: this.crypto.encrypt(password),
        verifiedAt: new Date(),
      },
    });
    this.events.emit('registry.account.created', projectId, { name, email, mode: 'generated' }, { actorId, resourceType: 'registryAccount', resourceId: account.id });
    return this.recordConnection(projectId, account, result.token, actorId);
  }

  /** Connect: the owner's account, verified against the registry. */
  private async connectExisting(projectId: string, email: string | null, name: string, password: string, actorId?: string) {
    const result = await this.provider.provision(name, password, true);
    if (result.rejected) {
      throw new UnauthorizedException(
        `The registry rejected ${name} with that password: it does not open that account. Nothing was connected.`,
      );
    }
    if (!result.ok || !result.token) {
      throw this.registryDown(result.error ?? 'the registry did not answer');
    }

    // One platform row per registry user, whatever the project: two
    // projects may connect the same account, independently. The email,
    // when given, is the notice recipient on the account row; a re-connect
    // without one does not wipe a recipient an earlier connect recorded.
    let account = await this.prisma.registryAccount.findUnique({ where: { name } });
    if (account) {
      account = await this.prisma.registryAccount.update({
        where: { id: account.id },
        data: {
          source: 'CONNECTED',
          credentialEnc: this.crypto.encrypt(password),
          verifiedAt: new Date(),
          ...(email ? { email } : {}),
        },
      });
    } else {
      account = await this.prisma.registryAccount.create({
        data: {
          name,
          email: email ?? null,
          source: 'CONNECTED',
          credentialEnc: this.crypto.encrypt(password),
          verifiedAt: new Date(),
        },
      });
    }

    this.events.emit('registry.account.connected', projectId, { name, email }, { actorId, resourceType: 'registryAccount', resourceId: account.id });
    return this.recordConnection(projectId, account, result.token, actorId);
  }

  /** The connection row, and what a fresh sign-in means for it. */
  private async recordConnection(projectId: string, account: { id: string; name: string }, token: string, actorId?: string) {
    const url = this.registryUrl();
    const connection = await this.prisma.projectRegistryConnection.upsert({
      where: { projectId_registryAccountId: { projectId, registryAccountId: account.id } },
      update: { state: 'VERIFIED', registryUrl: url, lastVerifiedAt: new Date() },
      create: {
        projectId,
        registryAccountId: account.id,
        registryUrl: url,
        state: 'VERIFIED',
        lastVerifiedAt: new Date(),
        updatePolicy: 'NOTIFY',
        notifyEmail: null,
      },
    });
    this.events.emit('registry.account.verified', projectId, { name: account.name }, { actorId, resourceType: 'registryConnection', resourceId: connection.id });
    const full = await this.prisma.projectRegistryConnection.findUniqueOrThrow({
      where: { id: connection.id },
      include: { account: true },
    });
    return this.connectionView(full, {
      registryToken: token,
      tokenNote:
        'Shown once: store it as FIDSCRIPT_REGISTRY_TOKEN (the build reads it as the registry auth token). It never appears in generated configuration files — those reference the variable.',
    });
  }

  /**
   * The honest re-check: the stored credential must open the registry now.
   * A verified connection is a fact with a date, not a badge that persists.
   */
  async verify(projectId: string, connectionId: string, actorId?: string) {
    const connection = await this.connectionOrThrow(projectId, connectionId);
    let password: string;
    try {
      password = this.crypto.decrypt(connection.account.credentialEnc);
    } catch {
      return { verified: false, reason: 'The stored credential can no longer be read: reconnect the account.' };
    }
    const result = await this.provider.provision(connection.account.name, password, true);
    if (result.ok) {
      await this.prisma.projectRegistryConnection.update({
        where: { id: connection.id },
        data: { state: 'VERIFIED', lastVerifiedAt: new Date() },
      });
      await this.prisma.registryAccount.update({ where: { id: connection.account.id }, data: { verifiedAt: new Date() } });
      this.events.emit('registry.account.verified', projectId, { name: connection.account.name }, { actorId, resourceType: 'registryConnection', resourceId: connection.id });
      return { verified: true, name: connection.account.name, at: new Date().toISOString() };
    }
    await this.prisma.projectRegistryConnection.update({
      where: { id: connection.id },
      data: { state: result.rejected ? 'DEGRADED' : 'UNREACHABLE' },
    });
    this.events.emit(
      'registry.account.verification_failed',
      projectId,
      { name: connection.account.name, rejected: result.rejected ?? false, detail: result.error },
      { actorId, resourceType: 'registryConnection', resourceId: connection.id },
    );
    return {
      verified: false,
      reason: result.rejected
        ? `The registry no longer accepts the stored password for ${connection.account.name}: it was changed out of band. Reconnect with the current one.`
        : `The registry did not answer: ${result.error ?? 'unreachable'}`,
    };
  }

  /**
   * Disconnect: the project stops using this account's packages.
   *
   * The assignments are preserved on purpose — the registry holds the
   * packages, and removing them from the project is a project decision,
   * not a disconnect side-effect. What the disconnect does: a generated
   * account with no other connection is revoked at the registry (every
   * token minted for it stops working), said truthfully; a connected
   * account keeps its registry user — the platform did not make it.
   */
  async disconnect(projectId: string, connectionId: string, actorId?: string) {
    const connection = await this.connectionOrThrow(projectId, connectionId);
    await this.prisma.projectRegistryConnection.update({
      where: { id: connection.id },
      data: { state: 'DISCONNECTED' },
    });

    const account = connection.account;
    const otherUsers = await this.prisma.projectRegistryConnection.count({
      where: {
        registryAccountId: account.id,
        state: { not: 'DISCONNECTED' },
        id: { not: connection.id },
      },
    });
    let revoked: boolean | 'user-side-only' = 'user-side-only';
    if (account.source === 'GENERATED' && otherUsers === 0) {
      const result = await this.provider.revoke(account.name);
      if (result.ok) {
        revoked = true;
        await this.prisma.registryAccount.delete({ where: { id: account.id } });
      } else if (result.unsupported) {
        revoked = 'user-side-only';
      } else {
        // The revocation failed for a reason: the account row stays, and
        // the caller hears the reason rather than a silent failure.
        throw new ServiceUnavailableException(`The registry could not be revoked: ${result.error}`);
      }
    }

    this.events.emit('registry.account.disconnected', projectId, { name: account.name, revoked }, { actorId, resourceType: 'registryConnection', resourceId: connection.id });
    return {
      disconnected: true,
      name: account.name,
      revoked,
      note:
        revoked === true
          ? 'The registry account was deleted and every token minted for it stopped working.'
          : revoked === 'user-side-only'
            ? 'This registry has no revocation the platform can drive: the account stays in the registry; the project simply no longer uses it.'
            : undefined,
      assignmentsPreserved: true,
    };
  }

  /** What the project's registry screen shows: the connections, the counts, the policy. */
  async overview(projectId: string) {
    const connections = await this.prisma.projectRegistryConnection.findMany({
      where: { projectId },
      include: { account: true },
      orderBy: { createdAt: 'asc' },
    });

    const assignments = await this.prisma.projectPackageAssignment.findMany({ where: { projectId } });
    const bySyncState: Record<string, number> = {};
    for (const a of assignments) bySyncState[a.syncState] = (bySyncState[a.syncState] ?? 0) + 1;

    const notices = await this.prisma.packageNotice.groupBy({
      where: { projectId, state: 'PENDING' },
      by: ['kind'],
      _count: { kind: true },
    });

    const pendingNotices = notices.reduce((sum, row) => sum + row._count.kind, 0);
    const updatesAvailable = assignments.filter(
      (a) => a.latestVersion && a.installedVersion && a.latestVersion !== a.installedVersion,
    ).length;

    return {
      registryUrl: this.registryUrl(),
      tokenUrl: this.provider.address().tokenUrl,
      connections: connections.map((c) => this.connectionView(c)),
      assignments: {
        total: assignments.length,
        bySyncState,
        updatesAvailable,
        packages: assignments,
      },
      notices: { pending: pendingNotices, byKind: Object.fromEntries(notices.map((n) => [n.kind, n._count.kind])) },
      revocation: this.provider.revocation,
    };
  }

  /**
   * The account's catalogue: what the registry holds, with this project's
   * choices marked on it.
   *
   * Read as the connected account, when one is: the registry's own
   * visibility rules are the answer, and a closed scope's packages appear
   * to the account that can reach them. The platform mints the token from
   * the stored credential at read time — nothing is kept, nothing is
   * logged, and the token's only life is this request.
   *
   * The honest limit, said in the answer and on the screen: the registry
   * records no per-account ownership, so the catalogue is what the
   * registry shows to that principal. The assignments are the project's
   * own facts.
   */
  async catalogue(projectId: string, scope?: string, query?: string) {
    let token: string | undefined;
    const connection = await this.prisma.projectRegistryConnection.findFirst({
      where: { projectId, state: { not: 'DISCONNECTED' } },
      include: { account: true },
      orderBy: { createdAt: 'desc' },
    });
    if (connection) {
      let password: string;
      try {
        password = this.crypto.decrypt(connection.account.credentialEnc);
      } catch {
        password = undefined as unknown as string;
      }
      if (password) {
        const result = await this.provider.provision(connection.account.name, password, true);
        if (result.ok && result.token) {
          token = result.token;
        }
      }
    }

    const catalog = token
      ? await this.catalogueService.readAll(token)
      : await this.catalogueService.catalogue();
    if (!catalog.reachable) {
      return {
        reachable: false,
        registryUrl: this.registryUrl(),
        packages: [],
        note: 'The registry did not answer: the catalogue cannot be read right now.',
      };
    }

    const assignments = await this.prisma.projectPackageAssignment.findMany({ where: { projectId } });
    const assigned = new Map(assignments.map((a) => [a.packageName, a]));

    const packages = catalog.packages
      .filter((p) => !scope || p.name.startsWith(scope.startsWith('@') ? scope : `@${scope}`))
      .filter((p) => !query || p.name.toLowerCase().includes(query.toLowerCase()))
      .map((p) => {
        const choice = assigned.get(p.name);
        return {
          name: p.name,
          scope: p.name.startsWith('@') ? p.name.slice(0, p.name.indexOf('/')) : '',
          latestVersion: p.version,
          description: p.description,
          assigned: Boolean(choice),
          installedVersion: choice?.installedVersion ?? null,
          desiredVersionRange: choice?.desiredVersionRange ?? null,
          syncState: choice?.syncState ?? null,
        };
      });

    return {
      reachable: true,
      registryUrl: this.registryUrl(),
      packages,
      note: scope
        ? `Filtered to the ${scope} scope. The registry records no per-account ownership: this is what it holds under that scope.`
        : connection
          ? `What the registry shows to ${connection.account.name}: its closed scopes included.`
          : 'Everything the registry shows anonymously. Connect an account to see what it can reach.',
    };
  }

  /**
   * Assign: the project chooses a package. The choice is what makes it
   * the project's — not the connection, not the registry, not anything
   * else. Nothing is installed yet: the version lands in a build when
   * one runs.
   */
  async assign(projectId: string, dto: AssignPackageDto, actorId?: string) {
    const packageName = dto.packageName.trim();
    if (!packageName) throw new BadRequestException('A package name is required');

    const latest = await this.packageVersion(packageName, projectId);

    // Which account's catalogue it was chosen from: the one said, or the
    // account of the project's newest connection. The column holds the
    // account, not the connection — the account is the catalogue.
    const accountRef =
      dto.registryAccountId ??
      (await this.prisma.projectRegistryConnection.findFirst({
        where: { projectId, state: { not: 'DISCONNECTED' } },
        include: { account: true },
        orderBy: { createdAt: 'desc' },
      }))?.account.id;

    const assignment = await this.prisma.projectPackageAssignment.upsert({
      where: { projectId_packageName: { projectId, packageName } },
      update: {
        registryAccountId: accountRef ?? undefined,
        desiredVersionRange: dto.versionRange ?? null,
        latestVersion: latest ?? null,
        syncState: 'UP_TO_DATE',
        lastError: null,
        lastSyncedAt: new Date(),
      },
      create: {
        projectId,
        registryAccountId: accountRef ?? null,
        packageName,
        packageScope: packageName.startsWith('@') ? packageName.slice(0, packageName.indexOf('/')) : null,
        desiredVersionRange: dto.versionRange ?? null,
        latestVersion: latest ?? null,
        syncState: 'UP_TO_DATE',
        lastSyncedAt: new Date(),
      },
    });

    this.events.emit('registry.package.assigned', projectId, { packageName, latestVersion: latest, versionRange: dto.versionRange ?? null }, { actorId, resourceType: 'packageAssignment', resourceId: assignment.id });
    return assignment;
  }

  /**
   * Unassign: the project stops choosing the package. The registry keeps
   * it — publishing is a registry fact, and deletion is the publisher's
   * act, not a project's.
   */
  async unassign(projectId: string, packageName: string, actorId?: string) {
    const row = await this.prisma.projectPackageAssignment.findUnique({
      where: { projectId_packageName: { projectId, packageName } },
    });
    if (!row) throw new NotFoundException('This package is not assigned to the project');
    await this.prisma.projectPackageAssignment.delete({ where: { id: row.id } });
    this.events.emit('registry.package.unassigned', projectId, { packageName }, { actorId, resourceType: 'packageAssignment', resourceId: row.id });
    return { packageName, unassigned: true };
  }

  /**
   * Answering a notice: the project's person speaks.
   *
   * `add` — the package becomes the project's (the notice is consumed);
   * `dismiss` — this one is closed, the registry keeps the package;
   * `ignore` — remembered for this project only: this package will not
   * be offered here again, and the ignore can be taken back from
   * settings while every other project is unaffected;
   * `restore` — the ignore is taken back, and the package comes back
   * into the questions the project is asked.
   */
  async answerNotice(
    projectId: string,
    noticeId: string,
    answer: 'add' | 'dismiss' | 'ignore' | 'restore',
    actorId?: string,
  ) {
    const notice = await this.prisma.packageNotice.findFirst({
      where: { id: noticeId, projectId },
    });
    if (!notice) throw new NotFoundException('No such notice on this project');

    if (answer === 'add') {
      const assignment = await this.assign(
        projectId,
        {
          packageName: notice.packageName,
          registryAccountId: notice.registryAccountId ?? undefined,
        },
        actorId,
      );
      await this.prisma.packageNotice.update({
        where: { id: notice.id },
        data: { state: 'APPLIED', actorId: actorId ?? null, actedAt: new Date() },
      });
      return { notice, assignment };
    }

    if (answer === 'restore') {
      // Taking back an ignore: the remembered row goes, and the next sync
      // cycle asks again if the package still warrants a question.
      await this.prisma.packageNotice.delete({ where: { id: notice.id } });
      this.events.emit(
        'registry.notice.ignored',
        projectId,
        { packageName: notice.packageName, restored: true },
        { actorId, resourceType: 'packageNotice', resourceId: notice.id },
      );
      return { notice, restored: true };
    }

    const next = answer === 'ignore' ? 'IGNORED' : 'DISMISSED';
    await this.prisma.packageNotice.update({
      where: { id: notice.id },
      data: { state: next, actorId: actorId ?? null, actedAt: new Date() },
    });
    this.events.emit(
      next === 'IGNORED' ? 'registry.notice.ignored' : 'registry.notice.dismissed',
      projectId,
      { packageName: notice.packageName },
      { actorId, resourceType: 'packageNotice', resourceId: notice.id },
    );
    return { notice, state: next };
  }

  /** The notices the project has, and the answered ones it can take back. */
  async notices(projectId: string) {
    const [pending, answered] = await Promise.all([
      this.prisma.packageNotice.findMany({
        where: { projectId, state: 'PENDING' },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.packageNotice.findMany({
        where: { projectId, state: { in: ['IGNORED', 'APPLIED', 'DISMISSED'] } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
      }),
    ]);
    return { pending, answered };
  }

  /** The connection's own settings: the update policy, where notices go. */
  async setConnectionSettings(
    projectId: string,
    connectionId: string,
    settings: { updatePolicy?: 'MANUAL' | 'NOTIFY' | 'AUTO_COMPAT'; notifyEmail?: string },
    actorId?: string,
  ) {
    const connection = await this.connectionOrThrow(projectId, connectionId);
    const updated = await this.prisma.projectRegistryConnection.update({
      where: { id: connection.id },
      data: {
        updatePolicy: settings.updatePolicy ?? connection.updatePolicy,
        notifyEmail:
          settings.notifyEmail === undefined
            ? connection.notifyEmail
            : settings.notifyEmail.trim() === ''
              ? null
              : settings.notifyEmail.trim(),
      },
    });
    this.events.emit('registry.connection.updated', projectId, { policy: updated.updatePolicy, notifyEmail: updated.notifyEmail }, { actorId, resourceType: 'registryConnection', resourceId: connection.id });
    return updated;
  }

  /**
   * The latest version of one package, straight from the registry — read
   * as the project's connected account, when it has one, because the
   * closed scopes answer only to their own. The package does not answer
   * when it does not exist: null, and the assignment proceeds without it
   * rather than inventing one.
   */
  private async packageVersion(packageName: string, projectId?: string): Promise<string | null> {
    let token: string | undefined;
    if (projectId) {
      const connection = await this.prisma.projectRegistryConnection.findFirst({
        where: { projectId, state: { not: 'DISCONNECTED' } },
        include: { account: true },
        orderBy: { createdAt: 'desc' },
      });
      if (connection) {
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
      }
    }
    try {
      const base = this.registryBase();
      const response = await fetch(
        `${base}/${encodeURIComponent(packageName).replace('%40', '@')}`,
        {
          headers: {
            Accept: 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as { 'dist-tags'?: Record<string, string> };
      return body['dist-tags']?.latest ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The connection's public shape — no credential, ever.
   */
  private connectionView(
    connection: {
      id: string;
      registryUrl: string;
      updatePolicy: string;
      notifyEmail: string | null;
      state: string;
      lastVerifiedAt: Date | null;
      lastCatalogueSyncAt: Date | null;
      account: {
        id: string;
        name: string;
        email: string | null;
        source: string;
        verifiedAt: Date | null;
      };
    },
    extra?: { registryToken?: string; tokenNote?: string },
  ) {
    return {
      id: connection.id,
      account: {
        id: connection.account.id,
        name: connection.account.name,
        email: connection.account.email,
        source: connection.account.source,
        verifiedAt: connection.account.verifiedAt,
      },
      state: connection.state,
      registryUrl: connection.registryUrl,
      updatePolicy: connection.updatePolicy,
      notifyEmail: connection.notifyEmail ?? connection.account.email ?? null,
      lastVerifiedAt: connection.lastVerifiedAt,
      lastCatalogueSyncAt: connection.lastCatalogueSyncAt,
      ...extra,
    };
  }

  private registryDown(detail: string) {
    return new ServiceUnavailableException(
      `The registry is not available: ${detail}. Nothing was connected.`,
    );
  }
}
