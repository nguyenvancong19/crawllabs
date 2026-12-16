/**
 * Export files (SAD 05 §5.11, 07): the `export_file` lifecycle and the joined read of one snapshot
 * that the Excel/CSV builder consumes (suppliers, claims with quotes, risks, human tasks, discovery log).
 */
import { sql } from "kysely";

import type { Db, Executor } from "../kysely.ts";
import { appendRunEvent } from "./run-events.ts";
import type { PersistedContact } from "./snapshots.ts";

export async function createExportFile(
  db: Executor,
  input: { runId: number; snapshotId: number; format: "xlsx" | "csv"; linkMode: "ui" | "signed"; exportConfigVersionId: number; linkExpiresAt?: Date | null; createdBy?: number | null },
): Promise<number> {
  const row = await db
    .insertInto("export_file")
    .values({
      run_id: input.runId,
      snapshot_id: input.snapshotId,
      format: input.format,
      link_mode: input.linkMode,
      link_expires_at: input.linkExpiresAt ?? null,
      export_config_version_id: input.exportConfigVersionId,
      created_by: input.createdBy ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return Number(row.id);
}

export interface ExportFileRecord {
  readonly id: number;
  readonly runId: number;
  readonly snapshotId: number;
  readonly format: "xlsx" | "csv";
  readonly linkMode: "ui" | "signed";
  readonly linkExpiresAt: Date | null;
  readonly exportConfigVersionId: number;
  readonly status: string;
  readonly blobKey: string | null;
  readonly createdAt: Date;
}

export async function getExportFile(db: Executor, id: number): Promise<ExportFileRecord | null> {
  const row = await db.selectFrom("export_file").selectAll().where("id", "=", String(id)).executeTakeFirst();
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: Number(row.run_id),
    snapshotId: Number(row.snapshot_id),
    format: row.format as "xlsx" | "csv",
    linkMode: row.link_mode as "ui" | "signed",
    linkExpiresAt: row.link_expires_at,
    exportConfigVersionId: Number(row.export_config_version_id),
    status: row.status,
    blobKey: row.blob_key,
    createdAt: row.created_at,
  };
}

/**
 * pending → ready | failed, once, with its event in the same transaction. Returns false when the
 * file was already finished (a retry after a success must not turn it into `failed`).
 */
export async function finishExportFile(db: Db, file: ExportFileRecord, outcome: { blobKey: string } | { error: string }): Promise<boolean> {
  const ready = "blobKey" in outcome;
  return db.transaction().execute(async (tx) => {
    const result = await tx
      .updateTable("export_file")
      .set({ status: ready ? "ready" : "failed", blob_key: ready ? outcome.blobKey : null, error: ready ? null : outcome.error, finished_at: sql`now()` })
      .where("id", "=", String(file.id))
      .where("status", "=", "pending")
      .executeTakeFirst();
    if (Number(result.numUpdatedRows) === 0) return false;
    await appendRunEvent(tx, file.runId, {
      type: ready ? "export.ready" : "export.failed",
      export_id: file.id,
      run_id: file.runId,
      download_url: null,
      error: ready ? null : outcome.error,
    });
    return true;
  });
}

export interface SnapshotExportRows {
  readonly snapshot: { readonly id: number; readonly runId: number; readonly seq: number; readonly createdAt: Date; readonly configVersions: Record<string, number> };
  readonly suppliers: readonly {
    supplierId: number;
    supplierKey: string;
    rank: number | null;
    inShortlist: boolean;
    regionStatus: "match" | "outside" | "unknown";
    isNew: boolean;
    supplierType: string;
    typeReason: string;
    canonical: Record<string, unknown>;
    verification: Record<string, string>;
    flags: { ruleId: string; level: "critical" | "warning" | "check" | "note"; message: string; claimId: number | null; computed: Record<string, unknown> | null }[];
    scoreTotal: number;
    breakdown: Record<string, unknown>;
    sources: { url: string; evidenceId: number }[];
    /** Lead scoring (v2) only; empty / null for legacy snapshots. */
    businessTags: string[];
    contacts: PersistedContact[] | null;
    priorityGroup: string | null;
    followUp: string | null;
    contactTotal: number | null;
    contactBreakdown: Record<string, unknown> | null;
  }[];
  readonly claims: readonly {
    supplierId: number;
    claimId: number;
    field: string;
    value: string;
    quote: string;
    url: string | null;
    evidenceId: number;
    sourceType: string;
    collectedAt: Date;
  }[];
  readonly humanTasks: readonly { id: number; kind: string; status: string; subject: string; reason: string | null; expiresAt: Date | null }[];
  readonly queries: readonly { source: string; queryText: string; lastRanAt: Date | null; status: string; resultCount: number | null; reason: string | null; attempts: number }[];
  readonly suppliersBySource: Record<string, number>;
  readonly urls: readonly { url: string; source: string; queryText: string | null; fetchStatus: string; createdSuppliers: string[]; updatedSuppliers: string[] }[];
  readonly configVersions: readonly { kind: string; id: number; sha256: string }[];
  readonly llmModels: readonly string[];
}

const name = (canonical: Record<string, unknown>, key: string) => String(canonical.name ?? canonical.legal_name ?? key);

export async function loadSnapshotExport(db: Executor, snapshotId: number): Promise<SnapshotExportRows> {
  const snap = await db.selectFrom("run_snapshot").selectAll().where("id", "=", String(snapshotId)).executeTakeFirstOrThrow();
  const runId = Number(snap.run_id);

  const versions = await db
    .selectFrom("supplier_version as v")
    .innerJoin("supplier as s", "s.id", "v.supplier_id")
    .innerJoin("score as sc", (join) => join.onRef("sc.snapshot_id", "=", "v.snapshot_id").onRef("sc.supplier_id", "=", "v.supplier_id"))
    .select(["v.supplier_id", "s.supplier_key", "s.first_seen_run", "v.shortlist_rank", "v.in_shortlist", "v.region_status", "v.is_new", "v.supplier_type", "v.type_reason", "v.canonical", "sc.total", "sc.breakdown",
      "v.business_tags", "v.contacts", "v.priority_group", "v.follow_up", "sc.contact_total", "sc.contact_breakdown"])
    .where("v.snapshot_id", "=", String(snapshotId))
    .execute();
  const verifications = await db.selectFrom("verification").select(["supplier_id", "field", "status"]).where("snapshot_id", "=", String(snapshotId)).execute();
  const flags = await db
    .selectFrom("risk_flag")
    .select(["supplier_id", "rule_id", "level", "message", "claim_id", "computed"])
    .where("snapshot_id", "=", String(snapshotId))
    .orderBy("id")
    .execute();
  const claims = await db
    .selectFrom("supplier_claim as sc")
    .innerJoin("claim as c", "c.id", "sc.claim_id")
    .innerJoin("evidence as e", "e.id", "c.evidence_id")
    .select(["sc.supplier_id", "c.id", "c.field", "c.raw_value", "c.quote", "c.source_type", "c.collected_at", "e.id as evidence_id", "e.final_url", "e.url"])
    .where("sc.snapshot_id", "=", String(snapshotId))
    .orderBy("sc.supplier_id")
    .orderBy("c.id")
    .execute();

  const bySupplier = <T extends { supplier_id: string }>(rows: readonly T[]) => {
    const map = new Map<number, T[]>();
    for (const row of rows) {
      const id = Number(row.supplier_id);
      const list = map.get(id);
      if (list) list.push(row);
      else map.set(id, [row]);
    }
    return map;
  };
  const vMap = bySupplier(verifications);
  const fMap = bySupplier(flags);
  const cMap = bySupplier(claims);

  const suppliers = versions.map((v) => {
    const id = Number(v.supplier_id);
    const sources = new Map<string, number>();
    for (const c of cMap.get(id) ?? []) {
      const url = c.final_url ?? c.url;
      if (url && !sources.has(url)) sources.set(url, Number(c.evidence_id));
    }
    return {
      supplierId: id,
      supplierKey: v.supplier_key,
      rank: v.shortlist_rank,
      inShortlist: v.in_shortlist,
      regionStatus: v.region_status as "match" | "outside" | "unknown",
      isNew: v.is_new,
      supplierType: v.supplier_type,
      typeReason: v.type_reason,
      canonical: v.canonical as Record<string, unknown>,
      verification: Object.fromEntries((vMap.get(id) ?? []).map((r) => [r.field, r.status])),
      flags: (fMap.get(id) ?? []).map((f) => ({
        ruleId: f.rule_id,
        level: f.level as "critical" | "warning" | "check" | "note",
        message: f.message,
        claimId: f.claim_id === null ? null : Number(f.claim_id),
        computed: f.computed as Record<string, unknown> | null,
      })),
      scoreTotal: Number(v.total),
      breakdown: v.breakdown as Record<string, unknown>,
      sources: [...sources].map(([url, evidenceId]) => ({ url, evidenceId })),
      businessTags: v.business_tags,
      contacts: v.contacts as PersistedContact[] | null,
      priorityGroup: v.priority_group,
      followUp: v.follow_up,
      contactTotal: v.contact_total === null ? null : Number(v.contact_total),
      contactBreakdown: v.contact_breakdown as Record<string, unknown> | null,
    };
  });

  const humanTasks = await db
    .selectFrom("human_task as t")
    .leftJoin("supplier as s", "s.id", "t.supplier_id")
    .select(["t.id", "t.kind", "t.status", "t.reason", "t.expires_at", "s.supplier_key", "t.query_log_ids"])
    .where("t.run_id", "=", String(runId))
    .orderBy("t.id")
    .execute();

  const queries = await db
    .selectFrom("query_log")
    .select(["source", "query_text", "last_ran_at", "status", "result_count", "reason_code", "reason_detail", "attempts"])
    .where("run_id", "=", String(runId))
    .orderBy("source")
    .orderBy("id")
    .execute();

  const { rows: sourceCounts } = await sql<{ source: string; suppliers: string }>`
    SELECT h.source, count(DISTINCT sc.supplier_id) AS suppliers
    FROM supplier_claim sc JOIN claim c ON c.id = sc.claim_id JOIN evidence e ON e.id = c.evidence_id JOIN raw_hit h ON h.id = e.raw_hit_id
    WHERE sc.snapshot_id = ${snapshotId}
    GROUP BY h.source
  `.execute(db);

  // URL → supplier: the supplier is "created" by the URL of its first evidence when it first appeared in this run.
  const { rows: urlRows } = await sql<{ id: string; url: string; source: string; fetch_status: string; query_text: string | null; supplier_ids: string[] | null }>`
    SELECT h.id, h.url, h.source, h.fetch_status,
      (SELECT q.query_text FROM raw_hit_query rq JOIN query_log q ON q.id = rq.query_log_id WHERE rq.raw_hit_id = h.id ORDER BY rq.rank NULLS LAST, q.id LIMIT 1) AS query_text,
      (SELECT array_agg(DISTINCT sc.supplier_id) FROM evidence e JOIN claim c ON c.evidence_id = e.id JOIN supplier_claim sc ON sc.claim_id = c.id AND sc.snapshot_id = ${snapshotId} WHERE e.raw_hit_id = h.id) AS supplier_ids
    FROM raw_hit h WHERE h.run_id = ${runId} ORDER BY h.id
  `.execute(db);
  const { rows: firstEvidence } = await sql<{ supplier_id: string; evidence_id: string; raw_hit_id: string | null }>`
    SELECT DISTINCT ON (sc.supplier_id) sc.supplier_id, e.id AS evidence_id, e.raw_hit_id
    FROM supplier_claim sc JOIN claim c ON c.id = sc.claim_id JOIN evidence e ON e.id = c.evidence_id
    WHERE sc.snapshot_id = ${snapshotId}
    ORDER BY sc.supplier_id, e.id
  `.execute(db);
  const versionById = new Map(versions.map((v) => [Number(v.supplier_id), v]));
  const creatorHit = new Map(firstEvidence.map((f) => [Number(f.supplier_id), f.raw_hit_id === null ? null : Number(f.raw_hit_id)]));
  const urls = urlRows.map((row) => {
    const ids = (row.supplier_ids ?? []).map(Number);
    const created: string[] = [];
    const updated: string[] = [];
    for (const id of ids) {
      const v = versionById.get(id);
      if (!v) continue;
      const label = name(v.canonical as Record<string, unknown>, v.supplier_key);
      const isCreator = Number(v.first_seen_run) === runId && creatorHit.get(id) === Number(row.id);
      (isCreator ? created : updated).push(label);
    }
    return { url: row.url, source: row.source, queryText: row.query_text, fetchStatus: row.fetch_status, createdSuppliers: created, updatedSuppliers: updated };
  });

  const configVersions = snap.config_versions as Record<string, number>;
  const versionRows = await db
    .selectFrom("config_version")
    .select(["id", "kind", "sha256"])
    .where("id", "in", Object.values(configVersions).map(String).concat(["0"]))
    .orderBy("kind")
    .execute();
  const { rows: models } = await sql<{ model: string }>`
    SELECT DISTINCT l.provider || '/' || l.model AS model
    FROM claim c JOIN evidence e ON e.id = c.evidence_id JOIN llm_call l ON l.id = c.llm_call_id
    WHERE e.run_id = ${runId} ORDER BY 1
  `.execute(db);

  return {
    snapshot: { id: snapshotId, runId, seq: snap.seq, createdAt: snap.created_at, configVersions },
    suppliers,
    claims: claims.map((c) => ({
      supplierId: Number(c.supplier_id),
      claimId: Number(c.id),
      field: c.field,
      value: c.raw_value,
      quote: c.quote,
      url: c.final_url ?? c.url,
      evidenceId: Number(c.evidence_id),
      sourceType: c.source_type,
      collectedAt: c.collected_at,
    })),
    humanTasks: humanTasks.map((t) => ({
      id: Number(t.id),
      kind: t.kind,
      status: t.status,
      subject: t.supplier_key ?? (t.query_log_ids.length > 0 ? `${t.query_log_ids.length} truy vấn` : ""),
      reason: t.reason,
      expiresAt: t.expires_at,
    })),
    queries: queries.map((q) => ({
      source: q.source,
      queryText: q.query_text,
      lastRanAt: q.last_ran_at,
      status: q.status,
      resultCount: q.result_count,
      reason: [q.reason_code, q.reason_detail].filter(Boolean).join(": ") || null,
      attempts: q.attempts,
    })),
    suppliersBySource: Object.fromEntries(sourceCounts.map((r) => [r.source, Number(r.suppliers)])),
    urls,
    configVersions: versionRows.map((r) => ({ kind: r.kind, id: Number(r.id), sha256: r.sha256 })),
    llmModels: models.map((m) => m.model),
  };
}

const BATCH_SNAPSHOT_CONCURRENCY = 4;

export interface BatchExportRows {
  readonly name: string;
  readonly createdAt: Date;
  readonly runs: readonly {
    readonly id: number;
    readonly status: string;
    readonly brandKeys: readonly string[];
    readonly cityKey: string;
    readonly product: string | null;
    readonly snapshotSeq: number | null;
    readonly suppliers: SnapshotExportRows["suppliers"];
  }[];
}

type RunFilter = (query: ReturnType<typeof runsForExport>) => ReturnType<typeof runsForExport>;

function runsForExport(db: Executor) {
  return db
    .selectFrom("run as r")
    .select([
      "r.id", "r.status", "r.brand_keys", "r.city_key", "r.created_at",
      sql<string | null>`r.criteria->'excel_batch'->>'name'`.as("batch_name"),
      sql<string | null>`r.criteria->'excel_batch'->>'product'`.as("product"),
      sql<string | null>`(SELECT s.id FROM run_snapshot s WHERE s.run_id = r.id ORDER BY s.seq DESC LIMIT 1)`.as("snapshot_id"),
    ])
    .orderBy("r.id");
}

/** Runs (owned by `createdBy`; null = any, for operations tooling) with the suppliers of their latest snapshot. */
async function loadRunsExport(db: Executor, filter: RunFilter, createdBy: number | null) {
  let query = filter(runsForExport(db));
  if (createdBy !== null) query = query.where("r.created_by", "=", String(createdBy));
  const rows = await query.execute();
  const runs = [];
  // A few snapshots at a time: parallel enough for ~25 runs, without taking the whole pool.
  for (let i = 0; i < rows.length; i += BATCH_SNAPSHOT_CONCURRENCY) {
    const chunk = rows.slice(i, i + BATCH_SNAPSHOT_CONCURRENCY);
    const snapshots = await Promise.all(chunk.map((row) => (row.snapshot_id === null ? null : loadSnapshotExport(db, Number(row.snapshot_id)))));
    runs.push(...chunk.map((row, j) => ({
      id: Number(row.id),
      status: row.status,
      brandKeys: row.brand_keys,
      cityKey: row.city_key,
      product: row.product?.trim() || null,
      snapshotSeq: snapshots[j]?.snapshot.seq ?? null,
      suppliers: snapshots[j]?.suppliers ?? [],
    })));
  }
  return { rows, runs };
}

/** The runs of an Excel batch, or null when the batch has no run visible to `createdBy`. */
export async function loadBatchExport(db: Executor, batchId: string, createdBy: number | null): Promise<BatchExportRows | null> {
  const { rows, runs } = await loadRunsExport(db, (q) => q.where(sql<boolean>`r.criteria->'excel_batch'->>'id' = ${batchId}`), createdBy);
  if (rows.length === 0) return null;
  return { name: `Đợt “${rows[0]!.batch_name ?? batchId}”`, createdAt: rows[0]!.created_at, runs };
}

/** Any runs merged into one file, or null unless every requested run is visible to `createdBy`. */
export async function loadCombinedExport(db: Executor, runIds: readonly number[], createdBy: number | null): Promise<BatchExportRows | null> {
  const ids = [...new Set(runIds)];
  if (ids.length === 0) return null;
  const { rows, runs } = await loadRunsExport(db, (q) => q.where("r.id", "in", ids.map(String)), createdBy);
  if (rows.length !== ids.length) return null;
  const createdAt = rows.reduce((first, row) => (row.created_at < first ? row.created_at : first), rows[0]!.created_at);
  return { name: `Gộp lần chạy ${ids.map((id) => `#${id}`).join(", ")}`, createdAt, runs };
}
