import { Injectable, Logger, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { StorageProviderFactory } from '@/modules/storage/providers/storage-provider.factory';
import { StorageAccessService } from '@/modules/storage/services/storage-access.service';
import { StorageCredentialsService } from '@/modules/storage/services/storage-credentials.service';
import * as crypto from 'crypto';

@Injectable()
export class StorageBucketService {
  private readonly logger = new Logger(StorageBucketService.name);
  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private providerFactory: StorageProviderFactory,
    private access: StorageAccessService,
    private credentials: StorageCredentialsService,
  ) {}

  async createBucket(
    userId: string,
    projectId: string,
    name: string,
    isPublic = false,
    provider = 'internal',
  ) {
    const project = await this.access.checkProjectAccess(userId, projectId);

    const existing = await this.prisma.bucket.findFirst({
      where: { projectId, name, provider },
    });
    if (existing) throw new ForbiddenException('Bucket with this name already exists');

    // Verify credentials are available for third-party providers
    if (provider !== 'internal') {
      const creds = await this.credentials.getProjectCredentials(projectId, provider);
      if (!creds) throw new ForbiddenException(`No credentials configured for provider '${provider}' in project settings`);
    }

    const svc = this.providerFactory.get(provider);
    await svc.makeBucket(name, project.slug, name);

    // A public bucket must actually be anonymously readable at the object
    // store — the `isPublic` flag alone is just a DB column and does nothing
    // without a public-read policy on the underlying bucket. Without this the
    // bucket 403s on every anonymous read, which is the "isPublic:true but
    // the file won't download" bug.
    if (isPublic) {
      await svc.makeBucketPublic?.(true, project.slug, name).catch((e) => {
        this.logger.warn(`could not set public read on ${name}: ${(e as Error).message}`);
      });
    }

    const bucket = await this.prisma.bucket.create({
      data: { projectId, name, provider, isPublic },
    });

    await this.eventService.emit('storage.bucket.created', projectId, {
      name,
      provider,
    });

    return bucket;
  }

  async listBuckets(userId: string, projectId: string) {
    await this.access.checkProjectAccess(userId, projectId);
    return this.prisma.bucket.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async deleteBucket(userId: string, projectId: string, bucketId: string) {
    const project = await this.access.checkProjectAccess(userId, projectId);

    const bucket = await this.prisma.bucket.findFirst({
      where: { id: bucketId, projectId },
    });
    if (!bucket) throw new NotFoundException('Bucket not found');

    // Check not empty
    const count = await this.prisma.file.count({ where: { bucketId } });
    if (count > 0) throw new ForbiddenException('Bucket is not empty — delete all files first');

    await this.prisma.bucket.delete({ where: { id: bucketId } });

    const svc = this.providerFactory.get(bucket.provider);
    await svc.removeBucket(bucket.name, project.slug, bucket.name);

    await this.eventService.emit('storage.bucket.deleted', projectId, {
      name: bucket.name,
      provider: bucket.provider,
    });

    return { success: true };
  }

  /**
   * Toggle a bucket's anonymous (public) readability, applying the matching
   * object-store policy so the state holds for real, not just in the DB row.
   * This is also how an existing bucket created before the fix (or flipped
   * on later) becomes actually public. Returns the public URL for a key.
   */
  async setBucketPublic(userId: string, projectId: string, bucketId: string, isPublic: boolean) {
    const project = await this.access.checkProjectAccess(userId, projectId);

    const bucket = await this.prisma.bucket.findFirst({
      where: { id: bucketId, projectId },
    });
    if (!bucket) throw new NotFoundException('Bucket not found');

    const svc = this.providerFactory.get(bucket.provider);
    let policyApplied = false;
    if (svc.makeBucketPublic) {
      policyApplied = await svc.makeBucketPublic(isPublic, project.slug, bucket.name).catch((e) => {
        this.logger.warn(`makeBucketPublic failed for ${bucket.name}: ${(e as Error).message}`);
        return false;
      });
    }

    const updated = await this.prisma.bucket.update({
      where: { id: bucketId },
      data: { isPublic },
    });

    const anySvc = svc as unknown as { getExternalUrl?: (key: string, slug?: string, name?: string) => string };
    const publicUrlTemplate = anySvc.getExternalUrl
      ? anySvc.getExternalUrl('<key>', project.slug, bucket.name)
      : null;

    return {
      bucket: updated,
      isPublic,
      policyApplied,
      // A public bucket serves objects at the store's public URL shape.
      publicUrlTemplate,
    };
  }
}