import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { blobUploadStatus, recordEvidence } from "@sourcinghub/db";
import { createTestDatabase, insertRun, pgAvailable, type TestDatabase } from "@sourcinghub/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBlobStore } from "../src/blob/factory.ts";
import { LocalBlobStore } from "../src/blob/local.ts";
import { spoolEvidence, uploadSpooled } from "../src/blob/outbox.ts";
import { S3BlobStore } from "../src/blob/s3.ts";
import { assertSafeKey, evidenceKey, exportKey, uploadKey, type BlobStore } from "../src/blob/store.ts";
import { SecretBox, SecretStore } from "../src/crypto/secret-box.ts";

const MINIO = {
  endpoint: process.env.TEST_S3_ENDPOINT ?? "http://127.0.0.1:59000",
  region: "us-east-1",
  bucket: `sourcing-test-${randomBytes(3).toString("hex")}`,
  accessKeyId: process.env.TEST_S3_ACCESS_KEY ?? "sourcing",
  secretAccessKey: process.env.TEST_S3_SECRET_KEY ?? "sourcing-dev-secret",
  forcePathStyle: true,
};
const minioAvailable = await fetch(`${MINIO.endpoint}/minio/health/live`).then(
  (r) => r.ok,
  () => false,
);
const SHA = "c0".repeat(32);

describe("key layout", () => {
  it("builds content-addressed and dated keys", () => {
    expect(evidenceKey(SHA, "shot.webp")).toBe(`evidence/c0/${SHA}/shot.webp`);
    expect(uploadKey(new Date("2026-03-05T10:00:00Z"), "u1", ".PNG")).toBe("uploads/2026/03/u1.png");
    expect(exportKey(7, 3, 12, new Date("2026-10-11T08:09:10.123Z"), "xlsx")).toBe("exports/7/3-20261011T080910Z-12.xlsx");
  });

  it.each(["../etc/passwd", "/abs", "a//b", "a/./b", "evidence/ab/x?y", ""])("rejects unsafe key %j", (key) => {
    expect(() => assertSafeKey(key)).toThrow(/Unsafe blob key/);
  });

  it("rejects a non-hash evidence id", () => {
    expect(() => evidenceKey("../../x", "shot.webp")).toThrow(/Not a sha256/);
  });

  it("chooses the backend from the environment", () => {
    expect(createBlobStore({ BLOB_BACKEND: "local", BLOB_LOCAL_ROOT: "/tmp/x" })).toBeInstanceOf(LocalBlobStore);
    expect(() => createBlobStore({})).toThrow(/Invalid blob settings/);
  });
});

describe("local store", () => {
  it("round-trips, reports existence and deletes", async () => {
    const store: BlobStore = new LocalBlobStore(mkdtempSync(join(tmpdir(), "blob-")));
    const key = evidenceKey(SHA, "page.html.gz");

    expect(await store.exists(key)).toBe(false);
    await store.put(key, Buffer.from("x"), { contentType: "text/html" });
    expect(Buffer.from(await store.get(key)).toString()).toBe("x");
    expect(await store.presignGet(key, { ttlS: 60 })).toMatch(/^file:\/\//);
    await store.delete(key);
    expect(await store.exists(key)).toBe(false);
  });
});

describe.skipIf(!minioAvailable)("S3 store on MinIO", () => {
  const store = new S3BlobStore(MINIO);
  beforeAll(() => store.ensureBucket());
  afterAll(() => store.destroy());

  it("stores, presigns and deletes", async () => {
    const key = evidenceKey(SHA, "page.html.gz");
    await store.put(key, gzipSync("<script>alert(1)</script>"), { contentType: "text/html", contentEncoding: "gzip" });

    expect(await store.exists(key)).toBe(true);
    // Third-party HTML is always an inert text download, whatever the caller asks for.
    const url = await store.presignGet(key, { ttlS: 60, contentType: "text/html" });
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="page\.html\.txt"/);
    expect(await response.text()).toBe("<script>alert(1)</script>");

    const named = await store.presignGet(key, { ttlS: 999_999, downloadAs: "trang gốc 页面.html" });
    expect(new URL(named).searchParams.get("X-Amz-Expires")).toBe("3600");
    expect((await fetch(named)).headers.get("content-disposition")).toContain("filename*=UTF-8''trang%20g%E1%BB%91c");

    await store.delete(key);
    expect(await store.exists(key)).toBe(false);
  });
});

describe.skipIf(!minioAvailable || !pgAvailable)("upload outbox", () => {
  const store = new S3BlobStore(MINIO);
  let t: TestDatabase;
  beforeAll(async () => {
    await store.ensureBucket();
    t = await createTestDatabase();
  });
  afterAll(async () => {
    store.destroy();
    await t?.drop();
  });

  it("refuses unknown spool file names", async () => {
    const files = JSON.parse('{"../escape": [1]}') as Record<string, Uint8Array>;
    await expect(spoolEvidence(mkdtempSync(join(tmpdir(), "spool-")), SHA, files)).rejects.toThrow(/Unknown evidence file/);
  });

  it("uploads spooled files once, marks the blob and clears the spool", async () => {
    const spool = mkdtempSync(join(tmpdir(), "spool-"));
    const sha = randomBytes(32).toString("hex");
    const runId = await insertRun(t.db);
    await recordEvidence(
      t.db,
      { runId, rawHitId: null, parentId: null, sourceType: "website", url: "https://a.cn/", finalUrl: "https://a.cn/", domain: "a.cn", httpStatus: 200, renderMode: "http", egress: "sg", fetchedAt: new Date() },
      { sha256: sha, contentType: "text/html", charset: "utf-8", byteSize: 4, textChars: 2, keyRaw: evidenceKey(sha, "page.html.gz"), keyText: evidenceKey(sha, "text.txt.gz") },
    );
    await spoolEvidence(spool, sha, { "page.html.gz": gzipSync("<p>hi</p>"), "text.txt.gz": gzipSync("hi") });
    await store.put(evidenceKey(sha, "text.txt.gz"), gzipSync("hi"), { contentType: "text/plain" }); // uploaded before a crash

    const result = await uploadSpooled(t.db, store, spool, sha);

    expect(result).toEqual({ uploaded: ["page.html.gz"], skipped: ["text.txt.gz"] });
    expect(await blobUploadStatus(t.db, sha)).toBe("uploaded");
    expect(existsSync(join(spool, sha))).toBe(false);
    expect(await uploadSpooled(t.db, store, spool, sha)).toEqual({ uploaded: [], skipped: [] });
  });
});

describe("secrets", () => {
  const key = (byte: number) => Buffer.alloc(32, byte);

  it("round-trips and binds the ciphertext to its provider", () => {
    const box = new SecretBox(new Map([[1, key(1)]]), 1);
    const sealed = box.seal("sk-live-123", "openai");

    expect(sealed.ciphertext.toString("utf8")).not.toContain("sk-live");
    expect(box.open(sealed, "openai")).toBe("sk-live-123");
    expect(() => box.open(sealed, "deepseek")).toThrow();
  });

  it("decrypts old key versions after rotation", () => {
    const old = new SecretBox(new Map([[1, key(1)]]), 1).seal("v1-secret", "qwen");
    const rotated = SecretBox.fromEnv({
      SECRETS_KEK: key(2).toString("base64"),
      SECRETS_KEK_VERSION: "2",
      SECRETS_KEK_PREVIOUS: `1:${key(1).toString("base64")}`,
    });

    expect(rotated.open(old, "qwen")).toBe("v1-secret");
    expect(rotated.seal("x", "qwen").keyVersion).toBe(2);
    expect(() => SecretBox.fromEnv({})).toThrow(/SECRETS_KEK/);
    expect(() => SecretBox.fromEnv({ SECRETS_KEK: key(1).toString("base64"), SECRETS_KEK_PREVIOUS: "x:abc" })).toThrow(/positive integer/);
    expect(() => rotated.open({ ciphertext: Buffer.alloc(3), nonce: Buffer.alloc(12), keyVersion: 2 }, "qwen")).toThrow(/Malformed/);
    expect(() => new SecretBox(new Map([[1, Buffer.alloc(8)]]), 1)).toThrow(/32 bytes/);
  });

  it.skipIf(!pgAvailable)("stores secrets encrypted in the database", async () => {
    const t = await createTestDatabase();
    try {
      const store = new SecretStore(t.db, new SecretBox(new Map([[1, key(3)]]), 1));
      await store.put("deepseek", "sk-ds", null);

      expect(await store.get("deepseek")).toBe("sk-ds");
      await expect(store.require("missing")).rejects.toThrow(/not configured/);
      const row = await t.db.selectFrom("provider_secret").select("ciphertext").executeTakeFirstOrThrow();
      expect(row.ciphertext.toString()).not.toContain("sk-ds");
    } finally {
      await t.drop();
    }
  });
});
