/**
 * Export a snapshot to Excel/CSV (SAD 05 §5.11) and store it under `exports/` in the blob store.
 * The export config is the version pinned on the export request, so re-exports are reproducible.
 */
import { qualityGate, targetLabel } from "@sourcinghub/core";
import { finishExportFile, getExportFile, getReferenceList, getRun, loadConfigVersions, loadSnapshotExport, type RunRecord } from "@sourcinghub/db";
import { buildExport, EXPORT_CONTENT_TYPES, exportConfigSchema, gateSuppliersOf, type ExportData } from "@sourcinghub/export";
import { exportKey } from "@sourcinghub/infra";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";

import { activeSerpFilter } from "../active-config.ts";
import type { WorkerDeps } from "../deps.ts";
import type { RunConfig } from "../run-config.ts";

const payloadSchema = z.object({ exportId: z.int().positive() });
const DAY_MS = 86_400_000;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function referenceListOf(deps: WorkerDeps, listId: number | null) {
  const list = listId === null ? null : await getReferenceList(deps.db, listId);
  return list ? { label: list.label, itemCount: list.itemCount } : null;
}

function runLabel(run: RunRecord, config: RunConfig): string {
  const brands = run.brandKeys.map((key) => config.keywords.brands[key]?.name_en ?? key).join(", ");
  return `${brands} · ${targetLabel(config.keywords, run.cityKey)} · #${run.id}`;
}

export function exportSnapshot(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { exportId } = payloadSchema.parse(raw);
    const file = await getExportFile(deps.db, exportId);
    if (!file || file.status !== "pending") return;
    if (file.linkMode === "signed" && !deps.evidenceLinkSecret) {
      // Configuration, not a transient error: retrying cannot help.
      await finishExportFile(deps.db, file, { error: "Link ký (signed) cần EVIDENCE_LINK_SECRET trên worker" });
      return;
    }
    try {
      const run = await getRun(deps.db, file.runId);
      if (!run) throw new Error(`run ${file.runId} not found`);
      const config = await deps.configs.get(run);
      const [exportVersion] = await loadConfigVersions(deps.db, [file.exportConfigVersionId]);
      const exportConfig = exportConfigSchema.parse(exportVersion?.body);
      const rows = await loadSnapshotExport(deps.db, file.snapshotId);
      const data: ExportData = {
        ...rows,
        run: {
          id: run.id,
          label: runLabel(run, config),
          status: run.status,
          brands: run.brandKeys,
          city: targetLabel(config.keywords, run.cityKey),
          supplierTypes: run.supplierTypes,
          sources: run.sources,
          mode: run.mode,
          createdAt: run.createdAt,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          keywordSetSha256: run.keywordSetSha256,
          snapshotSeq: rows.snapshot.seq,
          snapshotCreatedAt: rows.snapshot.createdAt,
          configVersions: rows.configVersions,
          llmModels: rows.llmModels,
          referenceList: await referenceListOf(deps, run.referenceListId),
        },
        qualityGate: qualityGate(gateSuppliersOf(rows.suppliers), await activeSerpFilter(deps.db)),
        brandNames: Object.fromEntries(Object.entries(config.keywords.brands).map(([key, b]) => [key, `${b.name_cn} / ${b.name_en}`])),
        riskRules: Object.fromEntries(config.risk.rules.map((r) => [r.id, { level: r.level, message: r.message }])),
      };
      const signed = file.linkMode === "signed";
      const expiresAt = file.linkExpiresAt ?? new Date(Date.now() + exportConfig.format.signed_link_ttl_days * DAY_MS);
      const buffer = await buildExport(
        data,
        exportConfig,
        {
          mode: file.linkMode,
          publicBaseUrl: deps.publicBaseUrl,
          exportId,
          ...(signed && { secret: deps.evidenceLinkSecret ?? undefined, expiresAt }),
        },
        file.format,
      );
      // Keyed by the request time, so a retry overwrites the same object instead of leaving orphans.
      const key = exportKey(run.id, rows.snapshot.seq, exportId, file.createdAt, file.format === "xlsx" ? "xlsx" : "csv.zip");
      await deps.blob.put(key, buffer, { contentType: EXPORT_CONTENT_TYPES[file.format] });
      if (!(await finishExportFile(deps.db, file, { blobKey: key }))) return;
      helpers.logger.info(`export ${exportId}: ${key} (${buffer.length} bytes)`);
      const outcomes = await deps.notifier?.(config.notify)?.notify({ type: "export.ready", export_id: exportId, run_id: run.id });
      for (const failed of outcomes?.filter((o) => !o.ok) ?? []) helpers.logger.warn(`notify ${failed.channel} failed: ${failed.error}`);
    } catch (error) {
      if (helpers.job.attempts < helpers.job.max_attempts) throw error;
      await finishExportFile(deps.db, file, { error: message(error).slice(0, 500) });
    }
  };
}
