/**
 * Smaller API read models: evidence metadata, export files, spend, source health, human tasks,
 * stored secrets (names only) and the run_event log for SSE replay.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export interface EvidenceMetaView {
  readonly id: number;
  readonly runId: number | null;
  readonly sourceType: string;
  readonly url: string | null;
  readonly finalUrl: string | null;
  readonly fetchedAt: Date;
  readonly httpStatus: number | null;
  readonly renderMode: string;
  readonly uploadStatus: string;
  readonly keys: { raw: string | null; text: string | null; shot: string | null; thumb: string | null };
  readonly shotDone: boolean;
}

export async function getEvidenceMeta(db: Executor, id: number): Promise<EvidenceMetaView | null> {
  const row = await db
    .selectFrom("evidence as e")
    .leftJoin("evidence_blob as b", "b.sha256", "e.blob_sha256")
    .select(["e.id", "e.run_id", "e.source_type", "e.url", "e.final_url", "e.fetched_at", "e.http_status", "e.render_mode", "b.upload_status", "b.key_raw", "b.key_text", "b.key_shot", "b.key_thumb", "b.shot_status"])
    .where("e.id", "=", String(id))
    .executeTakeFirst();
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id === null ? null : Number(row.run_id),
    sourceType: row.source_type,
    url: row.url,
    finalUrl: row.final_url,
    fetchedAt: row.fetched_at,
    httpStatus: row.http_status,
    renderMode: row.render_mode,
    uploadStatus: row.upload_status ?? "pending",
    keys: { raw: row.key_raw, text: row.key_text, shot: row.key_shot, thumb: row.key_thumb },
    shotDone: row.shot_status === "done" && row.key_shot !== null,
  };
}

/** Whether an export of this file still grants access (signed Excel links): exists and not expired. */
export async function exportLinkValid(db: Executor, exportId: number, runId: number | null): Promise<boolean> {
  const row = await db.selectFrom("export_file").select(["run_id", "link_mode", "link_expires_at"]).where("id", "=", String(exportId)).executeTakeFirst();
  if (!row || row.link_mode !== "signed") return false;
  if (row.link_expires_at && row.link_expires_at.getTime() < Date.now()) return false;
  return runId === null || Number(row.run_id) === runId;
}

export interface ExportView {
  readonly id: number;
  readonly runId: number;
  readonly format: string;
  readonly snapshotSeq: number;
  readonly status: string;
  readonly linkMode: string;
  readonly blobKey: string | null;
  readonly error: string | null;
  readonly createdAt: Date;
  readonly createdBy: string | null;
}

function exportsQuery(db: Executor) {
  return db
    .selectFrom("export_file as f")
    .innerJoin("run_snapshot as s", "s.id", "f.snapshot_id")
    .leftJoin("app_user as u", "u.id", "f.created_by")
    .select(["f.id", "f.run_id", "f.format", "s.seq", "f.status", "f.link_mode", "f.blob_key", "f.error", "f.created_at", "u.email"]);
}

type ExportRow = Awaited<ReturnType<ReturnType<typeof exportsQuery>["execute"]>>[number];

const toExport = (r: ExportRow): ExportView => ({
  id: Number(r.id),
  runId: Number(r.run_id),
  format: r.format,
  snapshotSeq: r.seq,
  status: r.status,
  linkMode: r.link_mode,
  blobKey: r.blob_key,
  error: r.error,
  createdAt: r.created_at,
  createdBy: r.email,
});

export async function listRunExports(db: Executor, runId: number): Promise<ExportView[]> {
  return (await exportsQuery(db).where("f.run_id", "=", String(runId)).orderBy("f.id", "desc").execute()).map(toExport);
}

export async function getExportView(db: Executor, id: number): Promise<ExportView | null> {
  const row = await exportsQuery(db).where("f.id", "=", String(id)).executeTakeFirst();
  return row ? toExport(row) : null;
}

// ─────────────────────────── usage ───────────────────────────

export interface UsageRowView {
  readonly bucket: string;
  readonly runId: number | null;
  readonly service: string;
  readonly units: number;
  readonly unitKind: string;
  readonly costUsd: number;
}

export async function usageRows(
  db: Executor,
  filters: { from: Date; to: Date; groupBy: "day" | "month" | "run" | "service"; runId?: number; service?: string; createdBy?: number },
): Promise<UsageRowView[]> {
  const bucket = {
    day: sql<string>`to_char(date_trunc('day', created_at), 'YYYY-MM-DD')`,
    month: sql<string>`to_char(date_trunc('month', created_at), 'YYYY-MM')`,
    run: sql<string>`coalesce(run_id::text, '-')`,
    service: sql<string>`service`,
  }[filters.groupBy];
  const runCol = filters.groupBy === "run" ? sql`run_id` : sql`NULL::bigint`;
  const { rows } = await sql<{ bucket: string; run_id: string | null; service: string; units: string; unit_kind: string; cost_usd: string }>`
    SELECT ${bucket} AS bucket, ${runCol} AS run_id, service, sum(units) AS units, unit_kind, sum(cost_usd) AS cost_usd
    FROM api_usage
    WHERE status IN ('reserved', 'committed') AND created_at >= ${filters.from} AND created_at < ${filters.to}
      ${filters.runId !== undefined ? sql`AND run_id = ${filters.runId}` : sql``}
      ${filters.createdBy !== undefined ? sql`AND run_id IN (SELECT id FROM run WHERE created_by = ${filters.createdBy})` : sql``}
      ${filters.service ? sql`AND service = ${filters.service}` : sql``}
    GROUP BY 1, 2, service, unit_kind
    ORDER BY 1 DESC, service`.execute(db);
  return rows.map((r) => ({
    bucket: r.bucket,
    runId: r.run_id === null ? null : Number(r.run_id),
    service: r.service,
    units: Number(r.units),
    unitKind: r.unit_kind,
    costUsd: Number(r.cost_usd),
  }));
}

/** Month-to-date spend per budget group (`serp`, `llm`), split into committed and reserved. */
export async function monthSpend(db: Executor): Promise<{ group: string; usedUsd: number; reservedUsd: number }[]> {
  const { rows } = await sql<{ grp: string; used: string; reserved: string }>`
    SELECT split_part(service, ':', 1) AS grp,
           coalesce(sum(cost_usd) FILTER (WHERE status = 'committed'), 0) AS used,
           coalesce(sum(cost_usd) FILTER (WHERE status = 'reserved'), 0) AS reserved
    FROM api_usage WHERE created_at >= date_trunc('month', now()) GROUP BY 1`.execute(db);
  return rows.map((r) => ({ group: r.grp, usedUsd: Number(r.used), reservedUsd: Number(r.reserved) }));
}

// ─────────────────────────── source health, human tasks, secrets ───────────────────────────

export async function listSourceHealth(db: Executor) {
  return db.selectFrom("source_health").selectAll().orderBy("key").execute();
}

export async function listHumanTasks(db: Executor, filters: { id?: number; status?: string; kind?: string; runId?: number; profileId?: number; includeGlobal?: boolean; createdBy?: number }) {
  let query = db
    .selectFrom("human_task as t")
    .leftJoin("run as r", "r.id", "t.run_id")
    .leftJoin("browser_profile as p", "p.id", "t.browser_profile_id")
    .leftJoin("app_user as u", "u.id", "t.claimed_by")
    .select([
      "t.id",
      "t.kind",
      "t.status",
      "t.run_id",
      "r.brand_keys",
      "r.city_key",
      "t.browser_profile_id",
      "p.label as profile_label",
      "t.supplier_id",
      "t.reason",
      "t.expires_at",
      "u.email as claimed_by",
      "t.claimed_by as claimed_by_id",
      "t.claimed_at",
      "t.created_at",
    ]);
  if (filters.createdBy !== undefined) query = query.where((eb) => filters.includeGlobal ? eb.or([eb("t.run_id", "is", null), eb("r.created_by", "=", String(filters.createdBy))]) : eb("r.created_by", "=", String(filters.createdBy)));
  if (filters.id !== undefined) query = query.where("t.id", "=", String(filters.id));
  if (filters.status) query = query.where("t.status", "=", filters.status);
  if (filters.kind) query = query.where("t.kind", "=", filters.kind);
  if (filters.runId !== undefined) query = query.where("t.run_id", "=", String(filters.runId));
  if (filters.profileId !== undefined) query = query.where("t.browser_profile_id", "=", String(filters.profileId));
  return query.orderBy("t.expires_at", "asc").orderBy("t.id").limit(500).execute();
}

export async function listSecretNames(db: Executor): Promise<{ provider: string; updatedAt: Date }[]> {
  const rows = await db.selectFrom("provider_secret").select(["provider", "updated_at"]).execute();
  return rows.map((r) => ({ provider: r.provider, updatedAt: r.updated_at }));
}

// ─────────────────────────── run events (SSE) ───────────────────────────

export interface StoredEvent {
  readonly id: number;
  readonly runId: number | null;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

const RETENTION = sql<Date>`now() - interval '30 days'`;

/** Events after `afterId` (oldest first), optionally of one run; capped so a long gap cannot flood a client. */
export async function eventsAfter(db: Executor, afterId: number, runId: number | null, limit = 1_000): Promise<StoredEvent[]> {
  let query = db.selectFrom("run_event").select(["id", "run_id", "type", "payload"]).where("id", ">", String(afterId)).where("created_at", ">", RETENTION);
  if (runId !== null) query = query.where("run_id", "=", String(runId));
  const rows = await query.orderBy("id").limit(limit).execute();
  return rows.map((r) => ({ id: Number(r.id), runId: r.run_id === null ? null : Number(r.run_id), type: r.type, payload: r.payload as Record<string, unknown> }));
}

export async function eventById(db: Executor, id: number): Promise<StoredEvent | null> {
  const r = await db.selectFrom("run_event").select(["id", "run_id", "type", "payload"]).where("id", "=", String(id)).executeTakeFirst();
  return r ? { id: Number(r.id), runId: r.run_id === null ? null : Number(r.run_id), type: r.type, payload: r.payload as Record<string, unknown> } : null;
}

export async function latestEventId(db: Executor): Promise<number> {
  const row = await db.selectFrom("run_event").select((eb) => eb.fn.max("id").as("id")).executeTakeFirst();
  return Number(row?.id ?? 0);
}
