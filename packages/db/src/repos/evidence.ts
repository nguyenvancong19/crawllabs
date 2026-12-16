/**
 * Evidence rows and the upload outbox (SAD 07 §7.2). A fetch records the evidence and, the first
 * time a content hash is seen, an `evidence_blob` row in `pending`; the `upload` job moves the spool
 * files to the blob store and marks the blob `uploaded`. Same content → same blob, never re-uploaded.
 */
import { sql } from "kysely";

import type { Executor, Tx } from "../kysely.ts";

export interface BlobRecord {
  readonly sha256: string;
  readonly contentType: string;
  readonly charset: string | null;
  readonly byteSize: number;
  readonly textChars: number | null;
  readonly keyRaw: string;
  readonly keyText: string | null;
  /** 64-bit simhash of the main text; groups copied directory pages (SAD 05 §5.4). */
  readonly simhash?: bigint | null;
}

export interface EvidenceRecord {
  readonly runId: number | null;
  readonly rawHitId: number | null;
  readonly parentId: number | null;
  readonly sourceType: "serp_baidu" | "serp_bing" | "website" | "directory" | "1688" | "amap" | "registry" | "manual_social";
  readonly url: string | null;
  readonly finalUrl: string | null;
  readonly domain: string | null;
  readonly httpStatus: number | null;
  readonly renderMode: "http" | "browser" | "cdp" | "api" | "manual";
  readonly egress: string | null;
  readonly fetchedAt: Date;
}

/**
 * Inserts the evidence (and its blob row when new) atomically; `newBlob` tells the caller to schedule
 * an upload. Runs in the caller's transaction, or opens one.
 */
export async function recordEvidence(
  db: Executor,
  evidence: EvidenceRecord,
  blob: BlobRecord | null,
): Promise<{ readonly evidenceId: number; readonly newBlob: boolean }> {
  if (!db.isTransaction) return db.transaction().execute((tx) => insertEvidence(tx, evidence, blob));
  return insertEvidence(db as Tx, evidence, blob);
}

async function insertEvidence(
  db: Tx,
  evidence: EvidenceRecord,
  blob: BlobRecord | null,
): Promise<{ readonly evidenceId: number; readonly newBlob: boolean }> {
  let newBlob = false;
  if (blob) {
    const inserted = await db
      .insertInto("evidence_blob")
      .values({
        sha256: blob.sha256,
        content_type: blob.contentType,
        charset: blob.charset,
        byte_size: blob.byteSize,
        text_chars: blob.textChars,
        key_raw: blob.keyRaw,
        key_text: blob.keyText,
        simhash: blob.simhash === undefined || blob.simhash === null ? null : blob.simhash.toString(),
      })
      .onConflict((oc) => oc.column("sha256").doNothing())
      .returning("sha256")
      .executeTakeFirst();
    newBlob = inserted !== undefined;
  }
  const row = await db
    .insertInto("evidence")
    .values({
      run_id: evidence.runId,
      raw_hit_id: evidence.rawHitId,
      parent_id: evidence.parentId,
      source_type: evidence.sourceType,
      url: evidence.url,
      final_url: evidence.finalUrl,
      domain: evidence.domain,
      http_status: evidence.httpStatus,
      render_mode: evidence.renderMode,
      egress: evidence.egress,
      blob_sha256: blob?.sha256 ?? null,
      fetched_at: evidence.fetchedAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { evidenceId: Number(row.id), newBlob };
}

export async function markBlobUploaded(db: Executor, sha256: string): Promise<void> {
  await db
    .updateTable("evidence_blob")
    .set({ upload_status: "uploaded", uploaded_at: sql`now()` })
    .where("sha256", "=", sha256)
    .execute();
}

export async function blobUploadStatus(db: Executor, sha256: string): Promise<string | null> {
  const row = await db.selectFrom("evidence_blob").select("upload_status").where("sha256", "=", sha256).executeTakeFirst();
  return row?.upload_status ?? null;
}

/** `upload_sweeper`: blobs still pending after `olderThanS`, oldest first. */
export async function stalePendingUploads(db: Executor, olderThanS: number, limit: number): Promise<string[]> {
  const rows = await db
    .selectFrom("evidence_blob")
    .select("sha256")
    .where("upload_status", "=", "pending")
    .where("created_at", "<", sql<Date>`now() - make_interval(secs => ${olderThanS})`)
    .orderBy("created_at")
    .limit(limit)
    .execute();
  return rows.map((row) => row.sha256);
}

export interface EvidenceDetail {
  readonly id: number;
  readonly runId: number | null;
  readonly sourceType: string;
  readonly url: string | null;
  readonly finalUrl: string | null;
  readonly domain: string | null;
  readonly blobSha256: string | null;
  readonly shotStatus: string | null;
}

export async function getEvidence(db: Executor, id: number): Promise<EvidenceDetail | null> {
  const row = await db
    .selectFrom("evidence as e")
    .leftJoin("evidence_blob as b", "b.sha256", "e.blob_sha256")
    .select(["e.id", "e.run_id", "e.source_type", "e.url", "e.final_url", "e.domain", "e.blob_sha256", "b.shot_status"])
    .where("e.id", "=", String(id))
    .executeTakeFirst();
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id === null ? null : Number(row.run_id),
    sourceType: row.source_type,
    url: row.url,
    finalUrl: row.final_url,
    domain: row.domain,
    blobSha256: row.blob_sha256,
    shotStatus: row.shot_status,
  };
}

export async function setShotStatus(
  db: Executor,
  sha256: string,
  status: "pending" | "done" | "failed",
  keys: { readonly shot: string; readonly thumb: string } | null = null,
): Promise<void> {
  await db
    .updateTable("evidence_blob")
    .set({ shot_status: status, ...(keys && { key_shot: keys.shot, key_thumb: keys.thumb, upload_status: "pending" }) })
    .where("sha256", "=", sha256)
    .execute();
}

/**
 * Directory pages that copy each other count as one source: returns the simhash of the earliest
 * directory page in the run within `maxDistance` bits, or null when this text is new.
 */
export async function similarDirectoryPage(db: Executor, runId: number, simhash: bigint, maxDistance = 3): Promise<bigint | null> {
  const { rows } = await sql<{ simhash: string }>`
    SELECT b.simhash FROM evidence e JOIN evidence_blob b ON b.sha256 = e.blob_sha256
    WHERE e.run_id = ${runId} AND e.source_type = 'directory' AND b.simhash IS NOT NULL
      AND bit_count((b.simhash # ${simhash.toString()}::bigint)::bit(64)) <= ${maxDistance}
    ORDER BY e.id LIMIT 1
  `.execute(db);
  return rows[0] ? BigInt(rows[0].simhash) : null;
}

export interface ExtractTarget {
  readonly evidenceId: number;
  readonly runId: number;
  readonly sha256: string;
  readonly sourceType: string;
  readonly domain: string | null;
  readonly finalUrl: string | null;
  /** Source group given to the page's rule claims at fetch time, if any. */
  readonly sourceGroup: string | null;
}

export async function extractTargets(db: Executor, evidenceIds: readonly number[]): Promise<ExtractTarget[]> {
  if (evidenceIds.length === 0) return [];
  const { rows } = await sql<{ id: string; run_id: string; blob_sha256: string; source_type: string; domain: string | null; final_url: string | null; source_group: string | null }>`
    SELECT e.id, e.run_id, e.blob_sha256, e.source_type, e.domain, coalesce(e.final_url, e.url) AS final_url,
      (SELECT c.source_group FROM claim c WHERE c.evidence_id = e.id ORDER BY c.id LIMIT 1) AS source_group
    FROM evidence e
    WHERE e.id = ANY(${evidenceIds.map(String)}::bigint[]) AND e.blob_sha256 IS NOT NULL
    ORDER BY e.id
  `.execute(db);
  return rows.map((row) => ({
    evidenceId: Number(row.id),
    runId: Number(row.run_id),
    sha256: row.blob_sha256,
    sourceType: row.source_type,
    domain: row.domain,
    finalUrl: row.final_url,
    sourceGroup: row.source_group,
  }));
}

export async function setEvidenceRelevance(db: Executor, evidenceId: number, relevant: boolean): Promise<void> {
  await db.updateTable("evidence").set({ is_relevant: relevant }).where("id", "=", String(evidenceId)).execute();
}

export async function blobSimhash(db: Executor, sha256: string): Promise<bigint | null> {
  const row = await db.selectFrom("evidence_blob").select("simhash").where("sha256", "=", sha256).executeTakeFirst();
  return row?.simhash ? BigInt(row.simhash) : null;
}

/** Leases that were taken but not completed go back to the queue now (deferred LLM calls). */
export async function releaseExtractLeases(db: Executor, runId: number, evidenceIds: readonly number[]): Promise<void> {
  if (evidenceIds.length === 0) return;
  await db
    .updateTable("extract_pending")
    .set({ leased_until: null })
    .where("run_id", "=", String(runId))
    .where("evidence_id", "in", evidenceIds.map(String))
    .execute();
}
