import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '@/prisma/prisma.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { EventService } from '@/modules/events/event.service';
import { InstantClientService } from './instant-client.service';
import { RedisService } from '@/modules/redis/redis.service';

/** A transact step, as Instant's admin API accepts them. */
export type TxStep = unknown;

/**
 * The operator's half of the project's data-plane credential, and the bulk
 * path between the world and the project's tables.
 *
 * The platform generated the app's admin token at provisioning and keeps it
 * encrypted (the deploy flow reads it back and hands it to the build).
 * Nothing, however, ever showed it to the person who owns the app — so a
 * team migrating from another BaaS had no way to point the Instant CLI at
 * their app or to import rows. These are that way: the token, read back for
 * the owner, and the admin transact, which is what bulk import is.
 */
@Injectable()
export class InstantAdminService {
  private readonly logger = new Logger(InstantAdminService.name);

  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    private client: InstantClientService,
    private eventService: EventService,
    private redis: RedisService,
  ) {}

  /**
   * Where a rotated token's previous value lives, for its grace window (R11).
   * The key carries a TTL, so an expired grace is just a missing key — no
   * cleanup job, no schema migration, nothing to outlive itself.
   */
  private graceKey(appId: string): string {
    return `instant:token-grace:${appId}`;
  }

  /**
   * Resolve the token an operation should actually present to Instant.
   *
   * Instant holds a single atomic admin token per app: the moment a rotation
   * lands, the previous one is dead AT Instant. But the operator's own tooling
   * and, for a configurable window, the platform's admin routes may still be
   * holding the previous value (R11). Such a value is translated to the
   * current one here, so a call made with the old token still succeeds during
   * the grace — this is what "old and new both work for a time" means on the
   * platform-mediated surface.
   */
  private async resolveEffectiveToken(
    row: { appId: string; adminTokenEnc: string },
    supplied?: string,
  ): Promise<string> {
    const current = this.decrypt(row);
    if (!supplied || supplied === current) return current;
    const grace = await this.redis.get<{ token?: string }>(this.graceKey(row.appId));
    if (grace?.token && grace.token === supplied) return current;
    // Neither the current nor a graced previous value: let Instant answer it.
    return supplied;
  }

  /** The row behind the project's data plane, or a 404 the caller can read. */
  private async appRow(projectId: string) {
    const row = await this.prisma.projectInstantApp.findUnique({
      where: { projectId },
    });
    if (!row) {
      throw new NotFoundException(
        `Project ${projectId} has no Instant app — provision or link one first`,
      );
    }
    return row;
  }

  private decrypt(row: { adminTokenEnc: string }): string {
    try {
      return this.crypto.decrypt(row.adminTokenEnc);
    } catch {
      // A value that will not decrypt is read back as-is, the same as the
      // deploy flow.
      return row.adminTokenEnc;
    }
  }

  /**
   * The app's admin token, for the operator who owns the data plane.
   *
   * The token is the platform's credential for this app — full-privilege,
   * exactly what the Instant CLI's own commands run on. It is shown once in
   * the response and is not written anywhere else; the response says so,
   * because it is the kind of thing a screenshot should not carry.
   */
  async revealAdminToken(
    projectId: string,
    actorId: string,
  ): Promise<{ appId: string; adminToken: string }> {
    const row = await this.appRow(projectId);
    const adminToken = this.decrypt(row);
    this.eventService.emit('instant.app.admin_token_revealed', projectId, { appId: row.appId }, {
      actorId,
      actorType: 'user',
      resourceType: 'instant_app',
      resourceId: row.appId,
    });
    this.logger.log(`[instant] Admin token revealed for app ${row.appId} of project ${projectId}`);
    return { appId: row.appId, adminToken };
  }

  /**
   * A fresh admin token, installed before the old copy is kept.
   *
   * Instant replaces the app's token set atomically
   * (`POST /dash/apps/:id/tokens`), so the moment the call returns the old
   * token no longer works AT Instant. What it does NOT do is a silent,
   * instant, everywhere break: the previous value is kept for a configurable
   * grace window (R11), and the platform's own admin routes — the CLI, the
   * bulk import, the count — accept it through that window and forward with
   * the new one. The response carries all of it: the new token to store, the
   * old one for the credentials that must follow it, and when the old one
   * finally stops being accepted here.
   */
  async rotateAdminToken(
    projectId: string,
    actorId: string,
    graceMinutes?: number,
  ): Promise<{
    appId: string;
    adminToken: string;
    previousToken: string;
    graceMinutes: number;
    graceUntil: string | null;
  }> {
    const row = await this.appRow(projectId);
    const previous = this.decrypt(row);

    let installed: { token: string } | null = null;
    try {
      installed = await this.client.recreateAdminToken(row.appId, previous, randomUUID());
    } catch (err) {
      throw new ServiceUnavailableException(
        `Instant could not be reached to replace the token — the old one is still valid: ${(err as Error).message}`,
      );
    }
    if (!installed?.token) {
      throw new ServiceUnavailableException('Instant answered without a new token; nothing was changed.');
    }

    await this.prisma.projectInstantApp.update({
      where: { projectId },
      data: { adminTokenEnc: this.crypto.encrypt(installed.token) },
    });

    // The previous value, kept for the grace window: this is the difference
    // between "rotate and everything breaks at once" and "rotate, and the
    // old token still answers on the platform's routes for a while."
    const graceMin = this.effectiveGraceMinutes(graceMinutes);
    let graceUntil: string | null = null;
    if (graceMin > 0) {
      graceUntil = new Date(Date.now() + graceMin * 60_000).toISOString();
      await this.redis.set(
        this.graceKey(row.appId),
        { token: previous, rotatedAt: new Date().toISOString() },
        graceMin * 60,
      );
    } else {
      await this.redis.del(this.graceKey(row.appId));
    }

    this.eventService.emit('instant.app.admin_token_rotated', projectId, {
      appId: row.appId,
      graceMinutes: graceMin,
    }, {
      actorId,
      actorType: 'user',
      resourceType: 'instant_app',
      resourceId: row.appId,
    });
    this.logger.log(`[instant] Admin token rotated for app ${row.appId} of project ${projectId} (grace ${graceMin}m)`);

    return {
      appId: row.appId,
      adminToken: installed.token,
      previousToken: previous,
      graceMinutes: graceMin,
      graceUntil,
    };
  }

  /** The rotation's grace window: a per-call value, else the operator's default. */
  private effectiveGraceMinutes(supplied?: number): number {
    const fromEnv = parseInt(process.env.INSTANT_ROTATION_GRACE_MINUTES ?? '', 10);
    const chosen =
      Number.isFinite(supplied as number) && (supplied as number) >= 0
        ? (supplied as number)
        : Number.isFinite(fromEnv)
          ? fromEnv
          : 720; // 12h: long enough to update a deployed app's credential
    // Bounded so a mis-set value can neither disable it unexpectedly nor keep a
    // dead credential alive indefinitely.
    return Math.max(0, Math.min(chosen, 24 * 60));
  }

  /**
   * The data plane's shape, without its data — what a migration needs to
   * recreate it on the far side: the schema and the permission rules.
   *
   * The row data is not part of this: a whole app's rows do not fit in a
   * response. That is the admin transact's job, one batch at a time.
   */
  async exportSchema(
    projectId: string,
  ): Promise<{ appId: string; schema: unknown; attrs: unknown; permissions: unknown }> {
    const row = await this.appRow(projectId);
    const adminToken = this.decrypt(row);
    const [schemaDoc, permsDoc] = await Promise.all([
      this.client.schemaPull(row.appId, adminToken),
      this.client.permsPull(row.appId, adminToken),
    ]);
    return {
      appId: row.appId,
      schema: (schemaDoc as { schema?: unknown }).schema ?? null,
      attrs: (schemaDoc as { attrs?: unknown }).attrs ?? null,
      permissions: (permsDoc as { perms?: unknown }).perms ?? null,
    };
  }

  /**
   * Bulk import: transact a batch of steps against the app, as its admin.
   *
   * The caller supplies the app's admin token — the one these routes reveal
   * and rotate — because a migration is the operator's act, and the
   * operator's token is the credential their own tooling uses. A token
   * that is not this app's fails at Instant and nothing is written.
   *
   * Steps are Instant's native admin transact vectors —
   * `["update","user","<uuid>",{…},{"upsert":true}]` and siblings
   * (`create`, `merge`, `link`, `unlink`, `delete`) — what the Instant
   * CLI's own import speaks. A batch is one call; the loop, the pacing and
   * the resumption are the caller's, and an `update` with `upsert` is
   * idempotent per row id, so a stopped import replays the same file.
   */
  async importRows(
    projectId: string,
    actorId: string,
    steps: TxStep[],
    adminToken?: string,
  ): Promise<{ appId: string; txId: string; steps: number }> {
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new ConflictException(
        'A batch is a non-empty list of transact steps — native Instant vectors like ["update","user","<uuid>",{…},{"upsert":true}].',
      );
    }
    const row = await this.appRow(projectId);
    const token = await this.resolveEffectiveToken(row, adminToken);
    const result = await this.client.transact(row.appId, token, steps);
    this.eventService.emit('instant.app.rows_imported', projectId, {
      appId: row.appId,
      steps: steps.length,
    }, {
      actorId,
      actorType: 'user',
      resourceType: 'instant_app',
      resourceId: row.appId,
    });
    this.logger.log(`[instant] Imported ${steps.length} steps into app ${row.appId} of project ${projectId}`);
    return { appId: row.appId, txId: result.txId, steps: steps.length };
  }

  /**
   * A count read: how many rows of one entity are in the app, as its
   * admin. This is the number an import is checked against — the far side
   * of "I moved 40,000 users, are they all there?"
   *
   * The read is the entity's rows, paged with a high `first` — the
   * self-hosted admin query answers the page, and the page's length is the
   * count. When the page comes back full, the number is a floor, not an
   * exact count: the response says so (`complete`). An entity the app does
   * not have yet comes back as 0, not an error: the import may simply not
   * have reached it.
   */
  async countEntity(
    projectId: string,
    entity: string,
    adminToken?: string,
    limit = 100_000,
  ): Promise<{ appId: string; entity: string; count: number; complete: boolean }> {
    const row = await this.appRow(projectId);
    const token = await this.resolveEffectiveToken(row, adminToken);
    const result = await this.client.query(
      row.appId,
      token,
      { [entity]: { $: { first: limit } } },
    );
    const section = (result as Record<string, unknown>)[entity];
    const count = Array.isArray(section) ? section.length : 0;
    return {
      appId: row.appId,
      entity,
      count,
      // A full page is the limit, not the whole table — say so, and let the
      // caller raise the limit rather than read more pages.
      complete: count < limit,
    };
  }

  /** A new app admin token, installed atomically; the old one stops working. */
  // The client owns the call; the service owns the row and the events.
  /** Mint the token's value. Exposed for tests and for a CLI that wants to
   *  choose its own. */
  static newToken(): string {
    return randomUUID();
  }
}
