/** `batch list` and `batch export`: the customer file of an Excel batch (export/batch-sheets). */
import { loadBatchExport, loadCombinedExport, type BatchExportRows, type Db } from "@sourcinghub/db";
import { batchExportData, buildBatchExport } from "@sourcinghub/export";
import { sql } from "kysely";

import { activeKeywords } from "../active-config.ts";
import { out, UsageError, writeOwnerOnly } from "./common.ts";

/** Latest Excel batches: id, name, number of runs, newest run. */
export async function batchList(db: Db): Promise<void> {
  const { rows } = await sql<{ id: string; name: string | null; runs: number; latest: Date }>`
    SELECT criteria->'excel_batch'->>'id' AS id, max(criteria->'excel_batch'->>'name') AS name, count(*)::int AS runs, max(created_at) AS latest
    FROM run WHERE criteria ? 'excel_batch' GROUP BY 1 ORDER BY latest DESC LIMIT 20`.execute(db);
  if (rows.length === 0) out("Chưa có đợt Excel nào.");
  for (const row of rows) out(`${row.id}  ${row.runs} run  ${row.latest.toISOString().slice(0, 16)}  ${row.name ?? ""}`);
}

/** Writes the merged "Nguồn tìm được tại <city>" workbook of a batch; returns the path. */
export async function batchExport(db: Db, batchId: string, file: string, force: boolean): Promise<string> {
  const batch = await loadBatchExport(db, batchId, null);
  if (!batch) throw new UsageError(`Không có đợt Excel ${batchId} (xem: make admin ARGS="batch list")`);
  return writeMerged(db, batch, file, force);
}

/** Same file for runs chosen by id (not necessarily one batch). */
export async function combinedExport(db: Db, runIds: readonly number[], file: string, force: boolean): Promise<string> {
  const runs = await loadCombinedExport(db, runIds, null);
  if (!runs) throw new UsageError(`Không tìm thấy đủ các run ${runIds.map((id) => `#${id}`).join(", ")}`);
  return writeMerged(db, runs, file, force);
}

async function writeMerged(db: Db, runs: BatchExportRows, file: string, force: boolean): Promise<string> {
  const buffer = await buildBatchExport(batchExportData(runs, await activeKeywords(db)), { font: "Microsoft YaHei", escapeFormulas: true });
  return writeOwnerOnly(file, buffer, force);
}
