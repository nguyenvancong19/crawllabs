import { apifyDiagnosticsSchema, type ApifyDiagnostics } from "@sourcinghub/core";
/**
 * Read models of runs for the API (SAD 08 §8.3): list/detail rows with live progress (query counts,
 * latest snapshot counts, spend), the discovery log and the snapshot list.
 */
import { sql, type SqlBool } from "kysely";

import { getSerpProgress, type SerpProgress } from "./serp-quota.ts";
import type { Executor } from "../kysely.ts";
import { get1688Progress, type Alibaba1688Progress } from "./alibaba1688-progress.ts";

export interface QueryCountsView {
  readonly total: number;
  readonly ok: number;
  readonly error: number;
  readonly blocked: number;
  readonly waiting: number;
  readonly pending: number;
  readonly running?: number;
  readonly skipped?: number;
  readonly partial?: number;
}

export interface PipelineProgressView {
  readonly total_urls: number; readonly pending_urls: number; readonly fetched_urls: number;
  readonly blocked_urls: number; readonly error_urls: number; readonly skipped_urls: number;
  readonly extract_pending: number; readonly human_pending: number;
}
export interface RunProgressView {
  readonly pipeline?: PipelineProgressView;
  readonly serp?: SerpProgress;
  readonly queries: QueryCountsView;
  readonly suppliers: number;
  readonly shortlist: number;
  readonly snapshotSeq: number | null;
  readonly apifyCost?: { known_usd:number; pending_runs:number; unavailable_runs:number; reused_runs:number };
  readonly costUsd: number;
  /** Queries answered from earlier runs' searches, and what those searches cost when they were paid. */
  readonly reusedQueries: number;
  readonly savedUsd: number;
  readonly alibaba1688?: Alibaba1688Progress;
}

export interface RunView {
  readonly id: number;
  readonly status: string;
  readonly mode: string;
  readonly hasOpenHumanTask: boolean;
  readonly archivedAt: Date | null;
  readonly brandKeys: readonly string[];
  readonly cityKey: string;
  readonly supplierTypes: readonly string[];
  readonly sources: readonly string[];
  readonly criteria: Readonly<Record<string, unknown>>;
  readonly extraKeywords: readonly string[];
  readonly configVersions: Readonly<Record<string, number>>;
  readonly failureReason: string | null;
  readonly referenceListId: number | null;
  readonly createdBy: number | null;
  readonly createdAt: Date;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly progress: RunProgressView;
}

export interface RunFilters {
  readonly batchId?: string;
  readonly status?: string;
  readonly brand?: string;
  readonly city?: string;
  readonly createdBy?: number;
  readonly hasOpenHumanTask?: boolean;
  readonly includeArchived?: boolean;
  readonly createdFrom?: Date;
  readonly createdTo?: Date;
}

interface RunViewRow {
  id: string;
  status: string;
  mode: string;
  has_open_human_task: boolean;
  archived_at: Date | null;
  brand_keys: string[];
  city_key: string;
  supplier_types: string[];
  sources: string[];
  criteria: Record<string, unknown>;
  extra_keywords: string[];
  config_versions: Record<string, number>;
  failure_reason: string | null;
  reference_list_id: string | null;
  created_by: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  q_total: string;
  q_ok: string;
  q_error: string;
  q_blocked: string;
  q_waiting: string;
  q_pending: string;
  q_running: string;
  q_skipped: string;
  q_reused: string;
  q_saved_usd: string | null;
  snapshot_seq: number | null;
  snapshot_counts: { suppliers?: number; shortlist?: number } | null;
  cost_usd: string;
  apify_known_usd:string; apify_pending:string; apify_unavailable:string; apify_reused:string;
  p_total: string; p_pending: string; p_fetched: string; p_blocked: string; p_error: string; p_skipped: string;
  extract_pending: string; human_pending: string;
}

const RUN_VIEW = sql<RunViewRow>`
  SELECT r.id, r.status, r.mode, r.has_open_human_task, r.archived_at, r.brand_keys, r.city_key, r.supplier_types,
         r.sources, r.criteria, r.extra_keywords, r.config_versions, r.failure_reason, r.reference_list_id,
         r.created_by, r.created_at, r.started_at, r.finished_at,
         q.total AS q_total, q.ok AS q_ok, q.error AS q_error, q.blocked AS q_blocked, q.waiting AS q_waiting, q.pending AS q_pending, q.running AS q_running, q.skipped AS q_skipped,
         q.reused AS q_reused, q.saved_usd AS q_saved_usd,
         s.seq AS snapshot_seq, s.counts AS snapshot_counts, u.cost_usd, u.apify_known_usd, ac.pending AS apify_pending, ac.unavailable AS apify_unavailable, ac.reused AS apify_reused,
         p.total AS p_total, p.pending AS p_pending, p.fetched AS p_fetched, p.blocked AS p_blocked,
         p.error AS p_error, p.skipped AS p_skipped, xp.n AS extract_pending, hp.n AS human_pending
  FROM run r
  LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE a.cost_status='pending' AND a.actor_run_id IS NOT NULL) AS pending, count(*) FILTER (WHERE a.cost_status='unavailable' OR a.status='uncertain') AS unavailable, count(*) FILTER (WHERE a.cost_status='reused') AS reused FROM apify_request a JOIN query_log q ON q.id=a.query_log_id WHERE q.run_id=r.id) ac ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS total,
      count(*) FILTER (WHERE fetch_status = 'pending') AS pending,
      count(*) FILTER (WHERE fetch_status = 'fetched') AS fetched,
      count(*) FILTER (WHERE fetch_status = 'blocked') AS blocked,
      count(*) FILTER (WHERE fetch_status = 'error') AS error,
      count(*) FILTER (WHERE fetch_status = 'skipped') AS skipped
    FROM raw_hit WHERE run_id = r.id
  ) p ON true
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM extract_pending WHERE run_id = r.id) xp ON true
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM human_task WHERE run_id = r.id AND status IN ('open', 'claimed')) hp ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS total,
           count(*) FILTER (WHERE status = 'ok') AS ok,
           count(*) FILTER (WHERE status = 'error') AS error,
           count(*) FILTER (WHERE status = 'blocked') AS blocked,
           count(*) FILTER (WHERE status = 'waiting_human') AS waiting,
           count(*) FILTER (WHERE status = 'pending' OR (status = 'scheduled' AND last_ran_at IS NULL)) AS pending,
           count(*) FILTER (WHERE status = 'running' OR (status = 'scheduled' AND last_ran_at IS NOT NULL)) AS running,
           count(*) FILTER (WHERE status = 'skipped') AS skipped,
           count(*) FILTER (WHERE checkpoint ? 'serp_cache_id') AS reused,
           sum((checkpoint->>'serp_cache_saved_usd')::numeric) AS saved_usd
    FROM query_log WHERE run_id = r.id
  ) q ON true
  LEFT JOIN LATERAL (SELECT seq, counts FROM run_snapshot WHERE run_id = r.id ORDER BY seq DESC LIMIT 1) s ON true
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(cost_usd), 0) AS cost_usd, coalesce(sum(cost_usd) FILTER (WHERE service LIKE 'apify:%'),0) AS apify_known_usd FROM api_usage WHERE run_id = r.id AND status IN ('reserved', 'committed')
  ) u ON true`;

function toRunView(row: RunViewRow): RunView {
  return {
    id: Number(row.id),
    status: row.status,
    mode: row.mode,
    hasOpenHumanTask: row.has_open_human_task,
    archivedAt: row.archived_at,
    brandKeys: row.brand_keys,
    cityKey: row.city_key,
    supplierTypes: row.supplier_types,
    sources: row.sources,
    criteria: row.criteria,
    extraKeywords: row.extra_keywords,
    configVersions: row.config_versions,
    failureReason: row.failure_reason,
    referenceListId: row.reference_list_id === null ? null : Number(row.reference_list_id),
    createdBy: row.created_by === null ? null : Number(row.created_by),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    progress: {
      queries: { total: +row.q_total, ok: +row.q_ok, error: +row.q_error, blocked: +row.q_blocked, waiting: +row.q_waiting, pending: +row.q_pending, running: +row.q_running, skipped: +row.q_skipped },
      suppliers: row.snapshot_counts?.suppliers ?? 0,
      shortlist: row.snapshot_counts?.shortlist ?? 0,
      snapshotSeq: row.snapshot_seq,
      costUsd: Number(row.cost_usd ?? 0),
      ...(row.sources.some(s=>s.startsWith("apify_")) && {apifyCost:{known_usd:Number(row.apify_known_usd??0),pending_runs:Number(row.apify_pending??0),unavailable_runs:Number(row.apify_unavailable??0),reused_runs:Number(row.apify_reused??0)}}),
      reusedQueries: Number(row.q_reused ?? 0),
      savedUsd: Number(row.q_saved_usd ?? 0),
      pipeline: { total_urls: Number(row.p_total ?? 0), pending_urls: Number(row.p_pending ?? 0),
        fetched_urls: Number(row.p_fetched ?? 0), blocked_urls: Number(row.p_blocked ?? 0), error_urls: Number(row.p_error ?? 0),
        skipped_urls: Number(row.p_skipped ?? 0), extract_pending: Number(row.extract_pending ?? 0), human_pending: Number(row.human_pending ?? 0) },
    },
  };
}

function runWhere(filters: RunFilters, beforeId: number | null) {
  const parts = [
    filters.includeArchived ? null : sql`r.archived_at IS NULL`,
    filters.batchId ? sql`r.criteria->'excel_batch'->>'id' = ${filters.batchId}` : null,
    filters.status ? sql`r.status = ${filters.status}` : null,
    filters.brand ? sql`${filters.brand} = ANY (r.brand_keys)` : null,
    filters.city ? sql`r.city_key = ${filters.city}` : null,
    filters.createdBy !== undefined ? sql`r.created_by = ${filters.createdBy}` : null,
    filters.hasOpenHumanTask !== undefined ? sql`r.has_open_human_task = ${filters.hasOpenHumanTask}` : null,
    filters.createdFrom ? sql`r.created_at >= ${filters.createdFrom}` : null,
    filters.createdTo ? sql`r.created_at < ${filters.createdTo}` : null,
    beforeId !== null ? sql`r.id < ${beforeId}` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? sql<SqlBool>`true` : sql<SqlBool>`${sql.join(parts, sql` AND `)}`;
}

/** Newest first; `beforeId` continues after the last row of the previous page. */
export async function listRunViews(db: Executor, filters: RunFilters, limit: number, beforeId: number | null): Promise<{ items: RunView[]; total: number }> {
  const { rows } = await sql<RunViewRow>`${RUN_VIEW} WHERE ${runWhere(filters, beforeId)} ORDER BY r.id DESC LIMIT ${limit}`.execute(db);
  const count = await sql<{ n: string }>`SELECT count(*) AS n FROM run r WHERE ${runWhere(filters, null)}`.execute(db);
  return { items: rows.map(toRunView), total: Number(count.rows[0]!.n) };
}

export async function getRunView(db: Executor, runId: number): Promise<RunView | null> {
  const { rows } = await sql<RunViewRow>`${RUN_VIEW} WHERE r.id = ${runId}`.execute(db);
  if (!rows[0]) return null;
  const run = toRunView(rows[0]);
  const serp = await getSerpProgress(db, runId, run.criteria);
  if (serp) Object.assign(run.progress, { serp });
  if (!run.sources.includes("alibaba1688")) return run;
  const progress = await get1688Progress(db, runId);
  return { ...run, progress: { ...run.progress, queries: { ...run.progress.queries, partial: progress.partial }, alibaba1688: progress.urls } };
}

// ─────────────────────────── run actions ───────────────────────────

/** queued/running/partial → cancelled; open queries and pending pages are skipped. */
export async function cancelRun(db: Executor, runId: number): Promise<boolean> {
  const result = await db
    .updateTable("run")
    .set({ status: "cancelled", finished_at: sql`now()` })
    .where("id", "=", String(runId))
    .where("status", "in", ["draft", "queued", "running", "partial"])
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return false;
  await db
    .updateTable("query_log")
    .set({ status: "skipped", reason_code: "CANCELLED", reason_detail: "Lần chạy đã được hủy.", next_attempt_at: null, updated_at: sql`now()` })
    .where("run_id", "=", String(runId))
    .where("status", "in", ["pending", "scheduled", "running", "waiting_human"])
    .execute();
  await db.updateTable("raw_hit").set({ fetch_status: "skipped" }).where("run_id", "=", String(runId)).where("fetch_status", "=", "pending").execute();
  await db.deleteFrom("extract_pending").where("run_id", "=", String(runId)).execute();
  return true;
}

export async function archiveRun(db: Executor, runId: number): Promise<boolean> {
  const result = await db.updateTable("run").set({ archived_at: sql`now()` }).where("id", "=", String(runId)).where("archived_at", "is", null).executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

/** blocked/error queries of the run back to `pending`; returns their ids (the caller enqueues discover). */
export async function reopenBlockedQueries(db: Executor, runId: number): Promise<number[]> {
  const rows = await db
    .updateTable("query_log")
    .set({ status: "pending", reason_code: null, reason_detail: null, next_attempt_at: null, updated_at: sql`now()` })
    .where("run_id", "=", String(runId))
    .where("status", "in", ["blocked", "error"])
    .where("source", "in", ["baidu", "bing_cn", "baidu_b2b", "alibaba1688"])
    .returning("id")
    .execute();
  if (rows.length > 0) {
    await db.updateTable("query_log").set({ checkpoint: sql`checkpoint - 'deadline'` })
      .where("id", "in", rows.map((row) => row.id)).where("source", "=", "alibaba1688").execute();
    await sql`UPDATE raw_hit h SET fetch_status = 'pending'
      WHERE h.run_id = ${runId} AND h.source = 'alibaba1688' AND h.fetch_status IN ('error', 'blocked')
      AND EXISTS (SELECT 1 FROM raw_hit_query x WHERE x.raw_hit_id = h.id AND x.query_log_id = ANY(${rows.map((r) => r.id)}::bigint[]))`.execute(db);
    // A finished run becomes active again while the retried queries run.
    await db
      .updateTable("run")
      .set({ status: "running", finished_at: null })
      .where("id", "=", String(runId))
      .where("status", "in", ["completed", "completed_with_pending", "failed"])
      .execute();
  }
  return rows.map((row) => Number(row.id));
}

/** Pins other config versions on the run (recompute with overrides; later snapshots use them). */
export async function overrideRunConfig(db: Executor, runId: number, overrides: Readonly<Record<string, number>>): Promise<void> {
  if (Object.keys(overrides).length === 0) return;
  await db
    .updateTable("run")
    .set({ config_versions: sql`config_versions || ${JSON.stringify(overrides)}::jsonb` })
    .where("id", "=", String(runId))
    .execute();
}

// ─────────────────────────── discovery log & snapshots ───────────────────────────

export interface SkippedUrlView {
  readonly stage?: "human_required";
  readonly url: string;
  readonly final_url: string | null;
  readonly reason_code: string;
  readonly reason_detail: string;
  readonly http_status: number | null;
  readonly skipped_at: string;
  readonly profile_id: number | null;
}

export interface QueryLogView {
  readonly apify?: ApifyDiagnostics;
  readonly id: number;
  readonly source: string;
  readonly queryText: string;
  readonly origin: string;
  readonly status: string;
  readonly reasonCode: string | null;
  readonly reasonDetail: string | null;
  readonly attempts: number;
  readonly resultCount: number | null;
  readonly egress: string | null;
  readonly lastRanAt: Date | null;
  readonly nextAttemptAt: Date | null;
  readonly skippedUrls: readonly SkippedUrlView[];
  readonly work?: { current_url: string | null; parent_url: string | null; matched_text: string | null; page_visits: number; wait_count: number };
  readonly attemptLog?: readonly {
    attemptNo: number;
    status: string;
    reasonCode: string | null;
    reasonDetail: string | null;
    resultCount: number | null;
    egress: string | null;
    startedAt: Date;
    finishedAt: Date;
  }[];
}

function queryWork(raw: unknown): NonNullable<QueryLogView["work"]> {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const current = typeof value.current_url === "string" ? value.current_url : null;
  const proof = current && value.proofs && typeof value.proofs === "object" ? (value.proofs as Record<string, { parent_url?: string; matched_text?: string }>)[current] : undefined;
  const count = (n: unknown) => typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  return { current_url: current, parent_url: proof?.parent_url ?? null, matched_text: proof?.matched_text ?? null, page_visits: count(value.page_visits), wait_count: count(value.wait_count) };
}

export async function listRunQueries(
  db: Executor,
  runId: number,
  filters: { source?: string; status?: string },
  limit: number,
  afterId: number | null,
  withAttempts: boolean,
): Promise<{ items: QueryLogView[]; total: number }> {
  let query = db.selectFrom("query_log").where("run_id", "=", String(runId));
  if (filters.source) query = query.where("source", "=", filters.source);
  if (filters.status) query = query.where("status", "=", filters.status);
  const total = await query.select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
  const rows = await (afterId === null ? query : query.where("id", ">", String(afterId)))
    .selectAll()
    .orderBy("id")
    .limit(limit)
    .execute();
  const attempts = withAttempts && rows.length > 0
    ? await db.selectFrom("query_attempt").selectAll().where("query_log_id", "in", rows.map((r) => r.id)).orderBy("attempt_no").execute()
    : [];
  const items = rows.map((row): QueryLogView => ({
    id: Number(row.id),
    source: row.source,
    queryText: row.query_text,
    origin: row.origin,
    status: row.status,
    reasonCode: row.reason_code,
    reasonDetail: row.reason_detail,
    attempts: row.attempts,
    resultCount: row.result_count,
    egress: row.egress,
    lastRanAt: row.last_ran_at,
    nextAttemptAt: row.next_attempt_at,
    ...(apifyDiagnosticsSchema.safeParse((row.checkpoint as Record<string,unknown>|null)?.apify_diagnostics).success ? {apify:apifyDiagnosticsSchema.parse((row.checkpoint as Record<string,unknown>).apify_diagnostics)} : {}),
    skippedUrls: (row.checkpoint as { url_skips?: SkippedUrlView[] } | null)?.url_skips ?? [],
    ...(row.source === "alibaba1688" && { work: queryWork(row.checkpoint) }),
    ...(withAttempts && {
      attemptLog: attempts
        .filter((a) => a.query_log_id === row.id)
        .map((a) => ({
          attemptNo: a.attempt_no,
          status: a.status,
          reasonCode: a.reason_code,
          reasonDetail: a.reason_detail,
          resultCount: a.result_count,
          egress: a.egress,
          startedAt: a.started_at,
          finishedAt: a.finished_at,
        })),
    }),
  }));
  return { items, total: Number(total.n) };
}

export interface SnapshotView {
  readonly id: number;
  readonly seq: number;
  readonly trigger: string;
  readonly requestId: string | null;
  readonly isFinal: boolean;
  readonly createdAt: Date;
  readonly counts: { suppliers: number; shortlist: number; new: number; critical: number };
}

export async function listSnapshots(db: Executor, runId: number): Promise<SnapshotView[]> {
  const rows = await db.selectFrom("run_snapshot").selectAll().where("run_id", "=", String(runId)).orderBy("seq", "desc").execute();
  return rows.map((row) => ({
    id: Number(row.id),
    seq: row.seq,
    trigger: row.trigger,
    requestId: row.request_id,
    isFinal: row.is_final,
    createdAt: row.created_at,
    counts: { suppliers: 0, shortlist: 0, new: 0, critical: 0, ...(row.counts as object) },
  }));
}

/** `latest` or a seq → the snapshot row id, or null when the run has none (yet). */
export async function resolveSnapshot(db: Executor, runId: number, ref: "latest" | number): Promise<{ id: number; seq: number } | null> {
  let query = db.selectFrom("run_snapshot").select(["id", "seq"]).where("run_id", "=", String(runId));
  query = ref === "latest" ? query.orderBy("seq", "desc").limit(1) : query.where("seq", "=", ref);
  const row = await query.executeTakeFirst();
  return row ? { id: Number(row.id), seq: row.seq } : null;
}
