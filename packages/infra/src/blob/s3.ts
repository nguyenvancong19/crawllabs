/** S3-compatible store: Cloudflare R2 (production default), MinIO (dev/CI), AWS S3 (ADR 0004). */
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { assertSafeKey, type BlobStore, type PresignOptions, type PutOptions } from "./store.ts";

export interface S3Settings {
  readonly endpoint?: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** MinIO needs path-style URLs; R2 and AWS work with virtual-hosted style. */
  readonly forcePathStyle?: boolean;
}

const MAX_PRESIGN_TTL_S = 3_600;
/** Third-party HTML must never render on the bucket origin (stored XSS): always a text download. */
const INERT_SUFFIXES = [".html.gz", ".html", ".htm"];

const isNotFound = (error: unknown) =>
  error instanceof S3ServiceException && (error.$metadata.httpStatusCode === 404 || error.name === "NotFound" || error.name === "NoSuchKey");

/** RFC 6266 filename that survives non-ASCII names. */
function attachment(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export class S3BlobStore implements BlobStore {
  private readonly client: S3Client;
  private bucketSetup: Promise<void> | null = null;

  constructor(private readonly settings: S3Settings) {
    this.client = new S3Client({
      ...(settings.endpoint && { endpoint: settings.endpoint }),
      region: settings.region,
      forcePathStyle: settings.forcePathStyle ?? false,
      credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
    });
  }

  async put(key: string, data: Uint8Array, options: PutOptions): Promise<void> {
    assertSafeKey(key);
    const command = new PutObjectCommand({
        Bucket: this.settings.bucket,
        Key: key,
        Body: data,
        ContentType: options.contentType,
        ...(options.contentEncoding && { ContentEncoding: options.contentEncoding }),
        ...(options.metadata && { Metadata: { ...options.metadata } }),
      });
    try { await this.client.send(command); }
    catch (error) {
      // A freshly started MinIO has no application bucket. Retry once after provisioning it;
      // permission/network errors remain visible rather than being mistaken for an empty export.
      if (!(error instanceof S3ServiceException) || error.name !== "NoSuchBucket") throw error;
      this.bucketSetup ??= this.ensureBucket().catch((problem) => { this.bucketSetup = null; throw problem; });
      await this.bucketSetup;
      await this.client.send(command);
    }
  }

  async exists(key: string): Promise<boolean> {
    assertSafeKey(key);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.settings.bucket, Key: key }));
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async get(key: string): Promise<Uint8Array> {
    assertSafeKey(key);
    const object = await this.client.send(new GetObjectCommand({ Bucket: this.settings.bucket, Key: key }));
    if (!object.Body) throw new Error(`Empty body for ${key}`);
    return object.Body.transformToByteArray();
  }

  async presignGet(key: string, options: PresignOptions): Promise<string> {
    assertSafeKey(key);
    const inert = INERT_SUFFIXES.some((suffix) => key.endsWith(suffix));
    const downloadAs = options.downloadAs ?? (inert ? "page.html.txt" : undefined);
    const contentType = inert ? "text/plain; charset=utf-8" : options.contentType;
    const command = new GetObjectCommand({
      Bucket: this.settings.bucket,
      Key: key,
      ...(downloadAs && { ResponseContentDisposition: attachment(downloadAs) }),
      ...(contentType && { ResponseContentType: contentType }),
    });
    return getSignedUrl(this.client, command, { expiresIn: Math.min(Math.max(1, options.ttlS), MAX_PRESIGN_TTL_S) });
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.settings.bucket, Key: key }));
  }

  /** Dev/CI convenience: create the bucket if it does not exist (production buckets are provisioned). */
  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.settings.bucket }));
    } catch (error) {
      if (!isNotFound(error)) throw error;
      await this.client.send(new CreateBucketCommand({ Bucket: this.settings.bucket }));
    }
  }

  destroy(): void {
    this.client.destroy();
  }
}
