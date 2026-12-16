/** Blob storage contract and key layout (SAD 07 §7.2). Keys are content-addressed for evidence. */
export interface PutOptions {
  readonly contentType: string;
  /** e.g. `gzip` for `page.html.gz`, so browsers and S3 clients decode transparently. */
  readonly contentEncoding?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface PresignOptions {
  readonly ttlS: number;
  /** Forces `Content-Disposition: attachment` with this file name. */
  readonly downloadAs?: string;
  /** Overrides the served Content-Type, e.g. `text/plain` for third-party HTML (no rendering). */
  readonly contentType?: string;
}

export interface BlobStore {
  put(key: string, data: Uint8Array, options: PutOptions): Promise<void>;
  exists(key: string): Promise<boolean>;
  get(key: string): Promise<Uint8Array>;
  presignGet(key: string, options: PresignOptions): Promise<string>;
  delete(key: string): Promise<void>;
}

const SHA256 = /^[0-9a-f]{64}$/;
const SAFE_KEY = /^[a-z0-9][a-z0-9._/-]*$/i;

/** Rejects keys that could escape a prefix or a local root (`..`, absolute paths, odd characters). */
export function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key) || key.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`Unsafe blob key: ${JSON.stringify(key)}`);
  }
}

export const EVIDENCE_FILES = ["page.html.gz", "text.txt.gz", "shot.webp", "shot-thumb.webp", "data.json.gz"] as const;
export type EvidenceFile = (typeof EVIDENCE_FILES)[number];

export function evidenceKey(sha256: string, file: EvidenceFile): string {
  if (!SHA256.test(sha256)) throw new Error(`Not a sha256: ${sha256}`);
  return `evidence/${sha256.slice(0, 2)}/${sha256}/${file}`;
}

export function evidenceFileOptions(file: EvidenceFile): PutOptions {
  switch (file) {
    case "page.html.gz":
      return { contentType: "text/html", contentEncoding: "gzip" };
    case "text.txt.gz":
      return { contentType: "text/plain; charset=utf-8", contentEncoding: "gzip" };
    case "data.json.gz":
      return { contentType: "application/json", contentEncoding: "gzip" };
    default:
      return { contentType: "image/webp" };
  }
}

export function uploadKey(now: Date, id: string, extension: string): string {
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `uploads/${now.getUTCFullYear()}/${month}/${id}.${extension.replace(/^\./, "").toLowerCase()}`;
}

/** One object per export request: the same request always maps to the same key. */
export function exportKey(runId: number, snapshotSeq: number, exportId: number, at: Date, extension: "xlsx" | "csv.zip"): string {
  const ts = at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `exports/${runId}/${snapshotSeq}-${ts}-${exportId}.${extension}`;
}
