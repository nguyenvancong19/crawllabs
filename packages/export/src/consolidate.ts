/**
 * One row per supplier across the runs of a batch (one run per brand or product): the same company
 * found for Lancôme and for YSL is listed once, with both brands. Two suppliers are the same when
 * they share a supplier key, a valid USCC, a mobile/landline number or the exact legal name; two
 * different USCCs are never merged.
 */
import { cleanUscc, isValidUscc, legalNameNorm } from "@sourcinghub/core";

import type { ExportSupplier } from "./model.ts";

export interface BatchRun {
  readonly id: number;
  readonly label: string;
  readonly status: string;
  readonly brands: readonly string[];
  /** Product focus of the run (Excel batch column "Sản phẩm"), if any. */
  readonly product: string | null;
  readonly snapshotSeq: number | null;
  readonly suppliers: readonly ExportSupplier[];
}

export interface ConsolidatedSupplier {
  readonly members: readonly { readonly runId: number; readonly supplierId: number }[];
  readonly name: string;
  readonly legalName: string | null;
  readonly uscc: string | null;
  readonly address: string | null;
  readonly phones: readonly string[];
  readonly websites: readonly string[];
  readonly supplierType: string;
  readonly brands: readonly string[];
  readonly products: readonly string[];
  /** Shades/sizes named with them: `ysl.candy_glow.5B`. */
  readonly variants: readonly string[];
  readonly bestScore: number;
  /** Brands of the runs that put the supplier in their Shortlist. */
  readonly shortlistBrands: readonly string[];
  readonly regionStatus: "match" | "outside" | "unknown";
  readonly critical: number;
  readonly warning: number;
  readonly sources: readonly string[];
  /** Lead scoring: the best group any run gave (A before B…, D only when every run said D). */
  readonly priorityGroup: string | null;
  readonly followUp: string | null;
  readonly contactTotal: number | null;
  readonly wechat: readonly string[];
}

const LEGAL_FORM = /(?:股份有限公司|有限责任公司|有限公司|分公司)$/u;
/** Mainland mobile/landline in E.164; 400/800 service numbers are shared by many sellers. */
const OWN_PHONE = /^\+86(?!400|800)\d{10,11}$/u;

const texts = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string" && v.trim() !== "");
const text = (value: unknown): string | null => texts(value)[0] ?? null;

interface Member {
  readonly run: BatchRun;
  readonly supplier: ExportSupplier;
}

function identities(s: ExportSupplier): string[] {
  const uscc = text(s.canonical.uscc);
  const legal = text(s.canonical.legal_name);
  return [
    `key:${s.supplierKey}`,
    ...(uscc && isValidUscc(uscc) ? [`uscc:${cleanUscc(uscc)}`] : []),
    ...texts(s.canonical.phone).filter((p) => OWN_PHONE.test(p)).map((p) => `phone:${p}`),
    ...(legal && LEGAL_FORM.test(legal.trim()) ? [`legal:${legalNameNorm(legal)}`] : []),
  ];
}

function usccOf(s: ExportSupplier): string | null {
  const uscc = text(s.canonical.uscc);
  return uscc && isValidUscc(uscc) ? cleanUscc(uscc) : null;
}

function groupMembers(members: readonly Member[]): Member[][] {
  const parent = members.map((_, i) => i);
  const usccs = members.map((m) => new Set([usccOf(m.supplier)].filter((u): u is string => u !== null)));
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const union = (a: number, b: number) => {
    const [ra, rb] = [find(a), find(b)];
    if (ra === rb) return;
    const [ua, ub] = [usccs[ra]!, usccs[rb]!];
    if (ua.size > 0 && ub.size > 0 && ![...ua].some((u) => ub.has(u))) return;
    parent[rb] = ra;
    usccs[ra] = new Set([...ua, ...ub]);
  };
  const owner = new Map<string, number>();
  members.forEach((m, i) => {
    for (const id of identities(m.supplier)) {
      const first = owner.get(id);
      if (first === undefined) owner.set(id, i);
      else union(first, i);
    }
  });
  const groups = new Map<number, Member[]>();
  members.forEach((m, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), m]));
  return [...groups.values()];
}

const unique = (values: readonly string[]) => [...new Set(values)];

const GROUP_ORDER: Readonly<Record<string, number>> = { A: 0, B: 1, C: 2, D: 3 };
const groupRank = (group: string | null | undefined) => (group ? GROUP_ORDER[group] ?? 4 : 4);

/** Company-owned values of a kind when lead scoring found contact points; the canonical field otherwise. */
function ownValues(all: readonly ExportSupplier[], kind: string, field: string): string[] {
  const scored = all.filter((s) => s.contacts);
  if (scored.length === 0) return unique(all.flatMap((s) => texts(s.canonical[field])));
  return unique(scored.flatMap((s) => s.contacts!.filter((c) => c.kind === kind && c.owner === "company").map((c) => c.value)));
}

function regionOf(group: readonly Member[]): ConsolidatedSupplier["regionStatus"] {
  const statuses = group.map((m) => m.supplier.regionStatus);
  if (statuses.includes("match")) return "match";
  return statuses.every((s) => s === "outside") ? "outside" : "unknown";
}

function merged(group: readonly Member[]): ConsolidatedSupplier {
  const best = [...group].sort((a, b) => b.supplier.scoreTotal - a.supplier.scoreTotal)[0]!.supplier;
  const all = group.map((m) => m.supplier);
  // The worst run's count, not a sum: merged runs often flag the same page twice.
  const levelCount = (level: string) => Math.max(...all.map((s) => s.flags.filter((f) => f.level === level).length));
  const grouped = [...all].sort((a, b) => groupRank(a.priorityGroup) - groupRank(b.priorityGroup) || b.scoreTotal - a.scoreTotal)[0]!;
  const contactTotals = all.map((s) => s.contactTotal).filter((t): t is number => typeof t === "number");
  return {
    members: group.map((m) => ({ runId: m.run.id, supplierId: m.supplier.supplierId })),
    name: text(best.canonical.name) ?? text(best.canonical.legal_name) ?? text(best.canonical.company_name) ?? `NCC #${best.supplierId}`,
    legalName: all.map((s) => text(s.canonical.legal_name)).find((v) => v !== null) ?? null,
    uscc: all.map(usccOf).find((v) => v !== null) ?? null,
    address: text(best.canonical.address) ?? all.map((s) => text(s.canonical.address)).find((v) => v !== null) ?? null,
    phones: ownValues(all, "phone", "phone"),
    wechat: ownValues(all, "wechat", "wechat"),
    websites: unique(all.flatMap((s) => texts(s.canonical.website))),
    supplierType: best.supplierType,
    brands: unique([...group.flatMap((m) => m.run.brands), ...all.flatMap((s) => texts(s.canonical.brands))]),
    products: unique(all.flatMap((s) => texts(s.canonical.products))),
    variants: unique(all.flatMap((s) => texts(s.canonical.product_variants))),
    bestScore: best.scoreTotal,
    shortlistBrands: unique(group.filter((m) => m.supplier.inShortlist).flatMap((m) => m.run.brands)),
    regionStatus: regionOf(group),
    critical: levelCount("critical"),
    warning: levelCount("warning"),
    sources: unique(all.flatMap((s) => s.sources.map((src) => src.url))),
    priorityGroup: grouped.priorityGroup ?? null,
    followUp: grouped.followUp ?? null,
    contactTotal: contactTotals.length > 0 ? Math.max(...contactTotals) : null,
  };
}

/** Suppliers of all runs, merged; Shortlisted first, then by best score and number of brands. */
export function consolidate(runs: readonly BatchRun[]): ConsolidatedSupplier[] {
  const members = runs.flatMap((run) => run.suppliers.map((supplier) => ({ run, supplier })));
  return groupMembers(members)
    .map(merged)
    .sort((a, b) =>
      Number(b.shortlistBrands.length > 0) - Number(a.shortlistBrands.length > 0)
      || groupRank(a.priorityGroup) - groupRank(b.priorityGroup)
      || b.bestScore - a.bestScore
      || b.brands.length - a.brands.length
      || a.name.localeCompare(b.name),
    );
}
