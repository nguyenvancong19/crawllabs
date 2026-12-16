/**
 * Where suppliers of a snapshot fall out on the way to the Shortlist, and which scoring criteria
 * hold them back (`run funnel`): what to fix next — more sources, registry lookups, addresses.
 */
import type { ExportSupplier } from "./model.ts";
import { supplierLabel } from "./sheets.ts";

export interface FunnelStage {
  readonly label: string;
  readonly count: number;
}

export interface CriterionStat {
  readonly criterion: string;
  readonly weight: number;
  readonly averagePoints: number;
  /** Share of the suppliers that got no point for it. */
  readonly zeroShare: number;
}

export interface NearMiss {
  readonly name: string;
  readonly score: number;
  readonly missing: readonly string[];
}

export interface Funnel {
  readonly stages: readonly FunnelStage[];
  readonly criteria: readonly CriterionStat[];
  readonly nearMisses: readonly NearMiss[];
}

interface Criterion {
  readonly weight: number;
  readonly points: number;
}

/** Types the legacy scoring kept off the Shortlist; lead scoring passes its own (`groups.d_types`). */
const NOT_SUPPLIERS = ["unrelated", "brand_owner", "retail", "oem"];
const MAX_NEAR_MISSES = 10;

function criteriaOf(s: ExportSupplier): [string, Criterion][] {
  return Object.entries(s.breakdown).filter((entry): entry is [string, Criterion] => {
    const value = entry[1] as Partial<Criterion> | null;
    return typeof value?.weight === "number" && typeof value.points === "number";
  });
}

export function shortlistFunnel(suppliers: readonly ExportSupplier[], minScore: number, notSuppliers: readonly string[] = NOT_SUPPLIERS): Funnel {
  const inArea = suppliers.filter((s) => s.regionStatus !== "outside");
  const suppliersOnly = inArea.filter((s) => !notSuppliers.includes(s.supplierType));
  const clean = suppliersOnly.filter((s) => !s.flags.some((f) => f.level === "critical"));
  const scored = clean.filter((s) => s.scoreTotal >= minScore);
  const stages: FunnelStage[] = [
    { label: "Nhà cung cấp trong snapshot", count: suppliers.length },
    { label: "Không ở ngoài khu vực", count: inArea.length },
    { label: "… trong đó địa chỉ xác nhận trong khu vực", count: inArea.filter((s) => s.regionStatus === "match").length },
    { label: `Là nhà cung cấp (loại trừ: ${notSuppliers.join(", ")})`, count: suppliersOnly.length },
    { label: "Không có cờ nghiêm trọng", count: clean.length },
    { label: `Đạt điểm tối thiểu ${minScore}`, count: scored.length },
    ...(["A", "B", "C", "D"] as const).flatMap((group) => {
      const count = inArea.filter((s) => s.priorityGroup === group).length;
      return suppliers.some((s) => s.contacts) ? [{ label: `Nhóm ${group}`, count }] : [];
    }),
    { label: "Vào Shortlist", count: suppliers.filter((s) => s.inShortlist).length },
  ];

  const byCriterion = new Map<string, { weight: number; points: number[] }>();
  for (const s of clean) {
    for (const [name, c] of criteriaOf(s)) {
      const entry = byCriterion.get(name) ?? { weight: c.weight, points: [] };
      entry.points.push(c.points);
      byCriterion.set(name, entry);
    }
  }
  const criteria = [...byCriterion].map(([criterion, { weight, points }]) => ({
    criterion,
    weight,
    averagePoints: points.reduce((a, b) => a + b, 0) / points.length,
    zeroShare: points.filter((p) => p === 0).length / points.length,
  })).sort((a, b) => b.weight - b.averagePoints - (a.weight - a.averagePoints));

  const nearMisses = clean
    .filter((s) => s.scoreTotal < minScore)
    .sort((a, b) => b.scoreTotal - a.scoreTotal)
    .slice(0, MAX_NEAR_MISSES)
    .map((s) => ({ name: supplierLabel(s), score: s.scoreTotal, missing: criteriaOf(s).filter(([, c]) => c.points === 0).map(([name]) => name) }));

  return { stages, criteria, nearMisses };
}
