import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { promises as fs } from 'fs';
import { join, resolve } from 'path';

/** Where uploaded files live. Local disk by default; any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces…) for scale. */
export interface FileStorage {
  put(key: string, buf: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
  readonly kind: string;
}

class LocalStorage implements FileStorage {
  kind = 'local';
  private dir = resolve(process.env.UPLOAD_DIR || './storage');
  async put(key: string, buf: Buffer) { await fs.mkdir(this.dir, { recursive: true }); await fs.writeFile(join(this.dir, key), buf, { mode: 0o600 }); }
  async get(key: string) { return fs.readFile(join(this.dir, key)); }
  async remove(key: string) { await fs.rm(join(this.dir, key), { force: true }); }
}

class S3Storage implements FileStorage {
  kind = 's3';
  private bucket = process.env.S3_BUCKET as string;
  private prefix = (process.env.S3_PREFIX || 'uploads/').replace(/^\/+/, '');
  private c = new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true' || !!process.env.S3_ENDPOINT,
    credentials: process.env.S3_ACCESS_KEY_ID ? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '' } : undefined,
  });
  async put(key: string, buf: Buffer, mime: string) { await this.c.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.prefix + key, Body: buf, ContentType: mime, ServerSideEncryption: process.env.S3_SSE === 'true' ? 'AES256' : undefined })); }
  async get(key: string) { const r = await this.c.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.prefix + key })); return Buffer.from(await (r.Body as any).transformToByteArray()); }
  async remove(key: string) { await this.c.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.prefix + key })); }
}

export function createStorage(): FileStorage {
  if ((process.env.STORAGE_DRIVER || 'local') === 's3') {
    if (!process.env.S3_BUCKET) throw new Error('STORAGE_DRIVER=s3 requires S3_BUCKET');
    return new S3Storage();
  }
  return new LocalStorage();
}
