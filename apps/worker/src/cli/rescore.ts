/**
 * `run rescore`: what the repo's default classify / risk / scoring (lead scoring, groups A–D) would
 * make of finished runs, next to what their latest snapshot says. Everything is computed in memory
 * and written to a workbook; no run, snapshot or config version is changed.
 */
import {
  classifyConfigSchema,
  isLeadScoring,
  recompute,
  riskConfigSchema,
  scoringConfigSchema,
  type LlmTypeSuggestion,
  type PriorityGroup,
  type SupplierResult,
} from "@sourcinghub/core";
import {
  getRun,
  loadReferenceItems,
  loadRegistryEntries,
  loadRunClaims,
  loadSnapshotExport,
  readDefaultConfigs,
  resolveSnapshot,
  todayOf,
  type Db,
} from "@sourcinghub/db";
import { FOLLOW_UP_LABELS, renderXlsx, TAG_LABELS, type Cell, type ColumnSpec, type SheetModel } from "@sourcinghub/export";

import { RunConfigCache } from "../run-config.ts";
import { UsageError, writeOwnerOnly } from "./common.ts";

const GROUPS: readonly PriorityGroup[] = ["A", "B", "C", "D"];
const col = (label: string, width?: number): ColumnSpec => ({ field: label, label, wrap: true, ...(width && { width }) });

interface RescoredRun {
  readonly runId: number;
  readonly label: string;
  readonly suppliers: readonly SupplierResult[];
  readonly before: ReadonlyMap<string, { rank: number | null; score: number; type: string }>;
}

/** Types the LLM suggested in the latest snapshot: reused so the preview spends nothing. */
async function previousLlmTypes(db: Db, snapshotId: number): Promise<Map<string, LlmTypeSuggestion>> {
  const rows = await db
    .selectFrom("supplier_version as v")
    .innerJoin("supplier as s", "s.id", "v.supplier_id")
    .select(["s.supplier_key", "v.supplier_type", "v.type_reason"])
    .where("v.snapshot_id", "=", String(snapshotId))
    .where("v.type_source", "=", "llm")
    .execute();
  return new Map(rows.map((r) => [r.supplier_key, { label: r.supplier_type, reason: r.type_reason }]));
}

async function rescoreRun(db: Db, runId: number, configDir: string): Promise<RescoredRun> {
  const run = await getRun(db, runId);
  if (!run) throw new UsageError(`Không có run #${runId}`);
  const snapshot = await resolveSnapshot(db, runId, "latest");
  if (!snapshot) throw new UsageError(`Run #${runId} chưa có snapshot`);
  const defaults = readDefaultConfigs(configDir);
  const scoring = scoringConfigSchema.parse(defaults.scoring);
  if (!isLeadScoring(scoring)) throw new UsageError("config/defaults/scoring.yaml chưa phải chấm điểm đầu mối (schema_ver \"2\")");
  // The run's own keywords (brands, products) stay: only how leads are judged changes.
  const { keywords } = await new RunConfigCache(db).get(run);
  const { suppliers } = recompute(
    {
      claims: await loadRunClaims(db, runId),
      targets: { brandKeys: run.brandKeys, cityKey: run.cityKey, supplierTypes: run.supplierTypes },
      today: todayOf(run),
      referenceItems: await loadReferenceItems(db, run.referenceListId),
      registryByKey: await loadRegistryEntries(db),
      llmTypes: await previousLlmTypes(db, snapshot.id),
    },
    { keywords, classify: classifyConfigSchema.parse(defaults.classify), risk: riskConfigSchema.parse(defaults.risk), scoring },
  );
  const previous = await loadSnapshotExport(db, snapshot.id);
  return {
    runId,
    label: `#${runId} ${run.brandKeys.join(", ")} · snapshot #${snapshot.seq}`,
    suppliers,
    before: new Map(previous.suppliers.map((s) => [s.supplierKey, { rank: s.rank, score: s.scoreTotal, type: s.supplierType }])),
  };
}

const name = (s: SupplierResult) => String(s.record.name ?? s.record.legal_name ?? s.supplierKey);
const ownPhones = (s: SupplierResult) => (s.contacts ?? []).filter((c) => c.kind === "phone" && c.owner === "company").map((c) => c.value).join("\n");

function sheets(runs: readonly RescoredRun[]): SheetModel[] {
  const summary: Cell[][] = runs.map((r) => {
    const inArea = r.suppliers.filter((s) => s.regionStatus !== "outside");
    const count = (group: PriorityGroup) => inArea.filter((s) => s.priorityGroup === group).length;
    const before = [...r.before.values()].filter((b) => b.rank !== null).length;
    return [r.label, r.suppliers.length, before, r.suppliers.filter((s) => s.shortlistRank !== null).length, ...GROUPS.map(count),
      inArea.filter((s) => !s.priorityGroup).length];
  });
  const rows: Cell[][] = runs.flatMap((r) =>
    [...r.suppliers]
      .sort((a, b) => (a.shortlistRank ?? Infinity) - (b.shortlistRank ?? Infinity) || b.score.total - a.score.total)
      .map((s): Cell[] => {
        const before = r.before.get(s.supplierKey);
        return [
          r.runId, name(s), s.priorityGroup ?? "—", s.followUp ? FOLLOW_UP_LABELS[s.followUp] ?? s.followUp : "", s.shortlistRank,
          s.score.total, s.score.contact?.total ?? null, before?.rank ?? null, before?.score ?? null,
          (s.businessTags ?? []).map((t) => TAG_LABELS[t] ?? t).join(", "), ownPhones(s),
          s.regionStatus === "outside" ? "Ngoài khu vực" : s.regionStatus === "match" ? "Trong khu vực" : "Chưa rõ",
        ];
      }),
  );
  return [
    {
      key: "summary",
      label: "Tổng hợp",
      tables: [{
        title: "Chấm điểm đầu mối (mặc định trong repo) so với snapshot hiện tại — chỉ xem trước, không lưu",
        columns: [col("Lần chạy", 36), col("Nhà cung cấp", 10), col("Shortlist cũ", 10), col("Shortlist mới", 10),
          ...GROUPS.map((g) => col(`Nhóm ${g}`, 8)), col("Chưa đủ dấu hiệu", 10)],
        rows: summary,
      }],
    },
    {
      key: "suppliers",
      label: "So sánh",
      tables: [{
        columns: [col("Run", 6), col("Nhà cung cấp", 32), col("Nhóm", 6), col("Trạng thái", 16), col("Hạng mới", 8), col("Điểm tiềm năng", 9),
          col("Độ đầy đủ liên hệ", 9), col("Hạng cũ", 8), col("Điểm cũ", 8), col("Mô hình kinh doanh", 28), col("SĐT của công ty", 18), col("Khu vực", 12)],
        rows,
      }],
    },
  ];
}

/** Writes the comparison workbook; returns its path. */
export async function rescorePreview(db: Db, runIds: readonly number[], file: string, force: boolean, configDir: string): Promise<string> {
  const runs: RescoredRun[] = [];
  for (const runId of runIds) runs.push(await rescoreRun(db, runId, configDir));
  const buffer = await renderXlsx(sheets(runs), { font: "Microsoft YaHei", escapeFormulas: true });
  return writeOwnerOnly(file, buffer, force);
}
