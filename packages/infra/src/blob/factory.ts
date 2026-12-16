/** Picks the blob backend from the environment (SAD 07 §7.2). */
import { z } from "zod";

import { LocalBlobStore } from "./local.ts";
import { S3BlobStore } from "./s3.ts";
import type { BlobStore } from "./store.ts";

const blobEnvSchema = z.discriminatedUnion("BLOB_BACKEND", [
  z.object({
    BLOB_BACKEND: z.literal("s3"),
    S3_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().default("auto"),
    S3_BUCKET: z.string().min(3),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
  }),
  z.object({ BLOB_BACKEND: z.literal("local"), BLOB_LOCAL_ROOT: z.string().min(1) }),
]);

export function createBlobStore(env: NodeJS.ProcessEnv = process.env): BlobStore {
  const result = blobEnvSchema.safeParse({ BLOB_BACKEND: "s3", ...env });
  if (!result.success) throw new Error(`Invalid blob settings: ${z.prettifyError(result.error)}`);
  const cfg = result.data;
  if (cfg.BLOB_BACKEND === "local") return new LocalBlobStore(cfg.BLOB_LOCAL_ROOT);
  return new S3BlobStore({
    ...(cfg.S3_ENDPOINT && { endpoint: cfg.S3_ENDPOINT }),
    region: cfg.S3_REGION,
    bucket: cfg.S3_BUCKET,
    accessKeyId: cfg.S3_ACCESS_KEY_ID,
    secretAccessKey: cfg.S3_SECRET_ACCESS_KEY,
    forcePathStyle: cfg.S3_FORCE_PATH_STYLE === "true",
  });
}
