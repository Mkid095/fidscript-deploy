import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StorageProvider, UploadResult, ConnectionTestResult } from './storage-provider.interface';
import { MinioBucketService } from './minio-bucket.service';

@Injectable()
export class MinioProvider implements StorageProvider, OnModuleInit {
  name = 'minio';
  private readonly logger = new Logger(MinioProvider.name);
  private client: any = null;
  private internalEndpoint = '';
  private externalEndpoint = '';

  constructor(
    private configService: ConfigService,
    private buckets: MinioBucketService,
  ) {
    this.internalEndpoint = this.configService.get<string>('MINIO_ENDPOINT', 'minio:9000');
    this.externalEndpoint = this.configService.get<string>('MINIO_EXTERNAL_ENDPOINT', this.internalEndpoint);
  }

  onModuleInit() {
    const [host, port = '9000'] = this.internalEndpoint.split(':');
    import('minio').then(({ Client }) => {
      this.client = new Client({
        endPoint: host,
        port: parseInt(port),
        useSSL: false,
        accessKey: this.configService.get<string>('MINIO_ACCESS_KEY', 'minioadmin'),
        secretKey: this.configService.get<string>('MINIO_SECRET_KEY', 'minioadmin'),
      });
      this.logger.log(`MinIO client initialized for ${this.internalEndpoint}`);
    }).catch(err => { this.logger.warn('MinIO client init failed: ' + err.message); });
  }

  private async ensureClient() {
    if (!this.client) { await new Promise(r => setTimeout(r, 500)); if (!this.client) throw new Error('MinIO client not initialized'); }
  }

  async testConnection(): Promise<ConnectionTestResult> {
    await this.ensureClient();
    try {
      // A HEAD against a sentinel bucket: it proves the store answers AND
      // that these credentials are accepted. `listBuckets` is not usable as
      // the probe — the platform's object store is RustFS, and the minio
      // client's ListAllMyBuckets probe misparses its answer ("Invalid
      // bucket name"). A resolved answer, `true` or `false`, is success:
      // the store spoke, which is the question this test asks.
      await this.client.bucketExists('fidscript-probe');
      return { ok: true, detail: `Object storage reachable at ${this.internalEndpoint}.` };
    } catch (err: unknown) {
      const message = (err as Error).message ?? String(err);
      this.logger.warn(`MinIO testConnection failed: ${message}`);
      if (/Access Denied|InvalidAccessKeyId/i.test(message)) {
        return { ok: false, error: 'MinIO access key/secret was rejected. Check MINIO_ACCESS_KEY / MINIO_SECRET_KEY.' };
      }
      if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i.test(message)) {
        return { ok: false, error: `Cannot reach MinIO at ${this.internalEndpoint}.` };
      }
      return { ok: false, error: message };
    }
  }

  async makeBucket(bucketName: string, projectSlug?: string, _bucketDisplayName?: string): Promise<void> {
    await this.ensureClient();
    const bname = projectSlug && _bucketDisplayName ? this.buckets.buildBucketName(projectSlug, _bucketDisplayName) : bucketName;
    try { await this.client.makeBucket(bname, ''); this.logger.log(`Bucket created: ${bname}`); }
    catch (err: any) {
      // MinIO reports "already exists" with two possible messages
      if (err.message?.includes('bucket already exists') || err.message?.includes('already own it')) return;
      throw err;
    }
  }

  async removeBucket(bucketName: string, projectSlug?: string, _bucketDisplayName?: string): Promise<void> {
    await this.ensureClient();
    const bname = projectSlug && _bucketDisplayName ? this.buckets.buildBucketName(projectSlug, _bucketDisplayName) : bucketName;
    try { await this.client.removeBucket(bname); }
    catch (err: any) { if (err.message?.includes('does not exist')) return; throw err; }
  }

  async upload(key: string, data: Buffer, mimeType?: string, projectSlug?: string, bucketDisplayName?: string): Promise<UploadResult> {
    await this.ensureClient();
    const bucket = this.buckets.resolveBucket(projectSlug, bucketDisplayName);
    const result = await this.client.putObject(bucket, key, data, { 'Content-Type': mimeType || 'application/octet-stream' });
    return { key, etag: result.etag ?? `"${Buffer.from(`${Date.now()}-${key}`).toString('base64')}"`, size: data.length, mimeType };
  }

  async download(key: string, projectSlug?: string, bucketDisplayName?: string): Promise<Buffer> {
    await this.ensureClient();
    const bucket = this.buckets.resolveBucket(projectSlug, bucketDisplayName);
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      this.client.getObject(bucket, key, (err: any, stream: any) => {
        if (err) return reject(err);
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
      });
    });
  }

  async delete(key: string, projectSlug?: string, bucketDisplayName?: string): Promise<void> {
    await this.ensureClient();
    await this.client.removeObject(this.buckets.resolveBucket(projectSlug, bucketDisplayName), key);
  }

  async list(prefix?: string, projectSlug?: string, bucketDisplayName?: string): Promise<string[]> {
    await this.ensureClient();
    const bucket = this.buckets.resolveBucket(projectSlug, bucketDisplayName);
    return new Promise((resolve, reject) => {
      const files: string[] = [];
      const stream = this.client.listObjects(bucket, prefix, true);
      stream.on('data', (obj: any) => files.push(obj.name));
      stream.on('end', () => resolve(files));
      stream.on('error', reject);
    });
  }

  async getSignedUrl(key: string, expiresInSeconds = 3600, projectSlug?: string, bucketDisplayName?: string): Promise<string> {
    await this.ensureClient();
    const bucket = this.buckets.resolveBucket(projectSlug, bucketDisplayName);
    const url = await this.client.presignedGetObject(bucket, key, expiresInSeconds);
    // Replace internal endpoint with external so the URL works outside the Docker network
    return url.replace(this.internalEndpoint, this.externalEndpoint);
  }

  getExternalUrl(key: string, projectSlug: string, bucketDisplayName: string): string {
    const ext = this.externalEndpoint.replace(/^https?:\/\//, '');
    return `https://${ext}/${this.buckets.buildBucketName(projectSlug, bucketDisplayName)}/${key}`;
  }

  /**
   * The URL of an object in a *platform-level* raw bucket (one not
   * `proj-…`-prefixed), e.g. the BIMI logo bucket. BIMI requires the logo
   * to be fetchable over HTTPS with no credentials, so this is the stable
   * public address a `_bimi` record points at.
   */
  publicUrl(key: string, rawBucket: string): string {
    const ext = this.externalEndpoint.replace(/^https?:\/\//, '');
    return `https://${ext}/${rawBucket}/${key}`;
  }

  /**
   * Make sure a raw bucket exists and is readable without credentials.
   * The policy is idempotent: re-asserting the same anonymous-read grant is
   * a no-op, so this is safe to run on every upload. Some object stores
   * (the platform's RustFS) do not answer policy calls — the bucket itself
   * is created and the grant is then reported as not set, not fatal: the
   * logo is uploaded either way, and the URL is checked by the caller.
   */
  async ensurePublicReadBucket(rawBucket: string): Promise<{ bucketReady: boolean; policySet: boolean }> {
    await this.ensureClient();
    try {
      await this.client.makeBucket(rawBucket, '');
      this.logger.log(`Bucket created: ${rawBucket}`);
    } catch (err: any) {
      if (err.message?.includes('bucket already exists') || err.message?.includes('already own it')) {
        /* already there */
      } else {
        throw err;
      }
    }
    let policySet = false;
    try {
      const policy = JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Principal: { AWS: ['*'] },
            Action: ['s3:GetObject'],
            Resource: [`arn:aws:s3:::${rawBucket}/*`],
          },
        ],
      });
      await this.client.setBucketPolicy(rawBucket, policy);
      policySet = true;
    } catch (err: any) {
      // Not every store answers policy calls; the URL may still be open.
      this.logger.warn(`Bucket policy for ${rawBucket} not set: ${err.message ?? err}`);
    }
    return { bucketReady: true, policySet };
  }
}
