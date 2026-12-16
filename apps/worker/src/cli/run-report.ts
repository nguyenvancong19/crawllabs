/** `run status`, `run wait` and `export download`: what an operator watches during a run. */
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import type { Db } from "@sourcinghub/db";
import { createBlobStore } from "@sourcinghub/infra";

import { out, plain, UsageError, userPath } from "./common.ts";

const TERMINAL = new Set(["completed", "completed_with_pending", "failed", "cancelled"]);
const SUCCESS = new Set(["completed", "completed_with_pending"]);

export async function runStatus(db: Db, runId: number): Promise<void> {
  const run = await db.selectFrom("run").selectAll().where("id", "=", String(runId)).executeTakeFirst();
  if (!run) throw new UsageError(`Không có run #${runId}`);
  const id = String(runId);
  out(`Run #${runId}: ${run.status}${run.failure_reason ? ` (${plain(run.failure_reason)})` : ""}`);
  out(`  ${run.brand_keys.join(", ")} · ${run.city_key} · ${run.supplier_types.join(", ")} · ${run.sources.join(", ")}`);
  out(`  tạo ${run.created_at.toISOString()} · bắt đầu ${run.started_at?.toISOString() ?? "-"} · xong ${run.finished_at?.toISOString() ?? "-"}`);
  const queries = await db.selectFrom("query_log").select(["source", "status", (eb) => eb.fn.countAll<string>().as("n")]).where("run_id", "=", id).groupBy(["source", "status"]).execute();
  out(`Truy vấn: ${queries.map((q) => `${q.source}/${q.status}=${q.n}`).join("  ") || "-"}`);
  const reasons = await db.selectFrom("query_log").select(["source", "reason_code", "reason_detail"]).where("run_id", "=", id).where("status", "in", ["error", "blocked"]).limit(5).execute();
  for (const r of reasons) out(`  ! ${r.source}: ${plain(r.reason_code)} ${plain(r.reason_detail)}`);
  const hits = await db.selectFrom("raw_hit").select(["fetch_status", (eb) => eb.fn.countAll<string>().as("n")]).where("run_id", "=", id).groupBy("fetch_status").execute();
  out(`Trang: ${hits.map((h) => `${h.fetch_status}=${h.n}`).join("  ") || "-"}`);
  const pending = await db.selectFrom("extract_pending").select((eb) => eb.fn.countAll<string>().as("n")).where("run_id", "=", id).executeTakeFirstOrThrow();
  out(`Chờ LLM extract: ${pending.n}`);
  const usage = await db
    .selectFrom("api_usage")
    .select(["service", "status", (eb) => eb.fn.sum<string>("cost_usd").as("usd"), (eb) => eb.fn.countAll<string>().as("n")])
    .where("run_id", "=", id)
    .groupBy(["service", "status"])
    .execute();
  out(`Chi phí: ${usage.map((u) => `${u.service} ${u.status} $${Number(u.usd).toFixed(4)} (${u.n})`).join("  ") || "-"}`);
  const snapshot = await db.selectFrom("run_snapshot").select(["seq", "is_final", "counts"]).where("run_id", "=", id).orderBy("seq", "desc").executeTakeFirst();
  out(`Snapshot: ${snapshot ? `#${snapshot.seq}${snapshot.is_final ? " (final)" : ""} ${JSON.stringify(snapshot.counts)}` : "-"}`);
  const files = await db.selectFrom("export_file").select(["id", "format", "status", "error"]).where("run_id", "=", id).orderBy("id").execute();
  for (const f of files) {
    const hint = f.status === "ready" ? `  → make admin ARGS="export download ${f.id} run${runId}.${f.format === "xlsx" ? "xlsx" : "zip"}"` : "";
    out(`Export #${f.id} ${f.format} ${f.status}${f.error ? ` — ${plain(f.error)}` : ""}${hint}`);
  }
}

export async function exportDownload(db: Db, exportId: number, file: string, force: boolean): Promise<string> {
  const row = await db.selectFrom("export_file").select(["status", "blob_key", "error"]).where("id", "=", String(exportId)).executeTakeFirst();
  if (!row) throw new UsageError(`Không có export #${exportId}`);
  if (row.status !== "ready" || !row.blob_key) throw new UsageError(`Export #${exportId} đang ${row.status}${row.error ? `: ${plain(row.error)}` : ""}`);
  const path = userPath(file);
  // Business data: owner-only file, and no silent overwrite (or write through a planted symlink).
  try {
    writeFileSync(path, await createBlobStore().get(row.blob_key), { flag: force ? "w" : "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new UsageError(`${path} đã tồn tại (thêm --force để ghi đè)`);
    throw error;
  }
  return path;
}

/** One progress line: status, queries done/total, pages fetched/total, LLM queue, spend. */
async function progressLine(db: Db, runId: number, status: string): Promise<string> {
  const id = String(runId);
  const q = await db
    .selectFrom("query_log")
    .select([(eb) => eb.fn.countAll<string>().as("total"), (eb) => eb.fn.count<string>("id").filterWhere("status", "not in", ["pending", "scheduled", "running"]).as("done")])
    .where("run_id", "=", id)
    .executeTakeFirstOrThrow();
  const h = await db
    .selectFrom("raw_hit")
    .select([(eb) => eb.fn.countAll<string>().as("total"), (eb) => eb.fn.count<string>("id").filterWhere("fetch_status", "=", "fetched").as("fetched")])
    .where("run_id", "=", id)
    .executeTakeFirstOrThrow();
  const pending = await db.selectFrom("extract_pending").select((eb) => eb.fn.countAll<string>().as("n")).where("run_id", "=", id).executeTakeFirstOrThrow();
  const spend = await db.selectFrom("api_usage").select((eb) => eb.fn.sum<string>("cost_usd").as("usd")).where("run_id", "=", id).where("status", "in", ["reserved", "committed"]).executeTakeFirstOrThrow();
  const time = new Date().toTimeString().slice(0, 8);
  return `[${time}] ${status} · truy vấn ${q.done}/${q.total} · trang tải ${h.fetched}/${h.total} · chờ LLM ${pending.n} · $${Number(spend.usd ?? 0).toFixed(4)}`;
}

export interface WaitOptions {
  readonly timeoutS: number;
  readonly intervalS: number;
  readonly outFile: string | null;
  readonly force: boolean;
}

/**
 * Follows a run until it ends and its automatic export is ready, then optionally downloads it.
 * Exit code: 0 done, 1 run failed/cancelled or export failed, 3 timeout.
 */
export async function runWait(db: Db, runId: number, options: WaitOptions): Promise<number> {
  const deadline = Date.now() + options.timeoutS * 1_000;
  let last = "";
  for (;;) {
    const run = await db.selectFrom("run").select("status").where("id", "=", String(runId)).executeTakeFirst();
    if (!run) throw new UsageError(`Không có run #${runId}`);
    const line = await progressLine(db, runId, run.status);
    if (line.slice(11) !== last) out(line);
    last = line.slice(11);
    if (TERMINAL.has(run.status)) break;
    if (Date.now() > deadline) {
      out(`Hết ${options.timeoutS}s mà run #${runId} chưa xong (worker vẫn chạy tiếp; xem lại bằng run status).`);
      return 3;
    }
    await sleep(options.intervalS * 1_000);
  }
  out("");
  await runStatus(db, runId);
  const status = (await db.selectFrom("run").select("status").where("id", "=", String(runId)).executeTakeFirstOrThrow()).status;
  if (!SUCCESS.has(status)) return 1;

  for (;;) {
    const file = await db.selectFrom("export_file").select(["id", "status", "error"]).where("run_id", "=", String(runId)).orderBy("id", "desc").executeTakeFirst();
    if (file?.status === "failed") {
      out(`Export #${file.id} lỗi: ${plain(file.error)}`);
      return 1;
    }
    if (file?.status === "ready") {
      if (options.outFile) out(`Đã lưu ${await exportDownload(db, Number(file.id), options.outFile, options.force)}`);
      return 0;
    }
    if (Date.now() > deadline) {
      out(`Hết ${options.timeoutS}s mà file export của run #${runId} chưa sẵn sàng.`);
      return 3;
    }
    await sleep(Math.min(options.intervalS, 5) * 1_000);
  }
}
