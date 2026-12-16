import type { BudgetStatus } from "@/api/types";

export const WARN_RATIO = 0.8;

export interface BudgetShare {
  /** Bar widths, 0–100, used + reserved ≤ 100. */
  usedPct: number;
  reservedPct: number;
  /** (used + reserved) / limit, unclamped — can exceed 1. */
  ratio: number;
  remainingUsd: number;
  level: "ok" | "warning" | "exceeded";
}

const safe = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export function budgetShare(budget: Pick<BudgetStatus, "limit_usd" | "used_usd" | "reserved_usd">): BudgetShare {
  const limit = safe(budget.limit_usd);
  const used = safe(budget.used_usd);
  const reserved = safe(budget.reserved_usd);
  if (limit === 0) {
    return { usedPct: 0, reservedPct: 0, ratio: used + reserved > 0 ? Number.POSITIVE_INFINITY : 0, remainingUsd: 0, level: used + reserved > 0 ? "exceeded" : "ok" };
  }
  const usedPct = Math.min(100, (used / limit) * 100);
  const reservedPct = Math.min(100 - usedPct, (reserved / limit) * 100);
  const ratio = (used + reserved) / limit;
  return {
    usedPct, reservedPct, ratio,
    remainingUsd: Math.max(0, limit - used - reserved),
    level: ratio >= 1 ? "exceeded" : ratio >= WARN_RATIO ? "warning" : "ok",
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar date as `YYYY-MM-DD` (what <input type=date> uses). */
export function toDateInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Default range: first day of this month → today. */
export function defaultRange(now: Date): { from: string; to: string } {
  return { from: toDateInput(new Date(now.getFullYear(), now.getMonth(), 1)), to: toDateInput(now) };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Inclusive local-day range → ISO instants for the API (`to` is the start of the next day, exclusive).
 * Returns null when a date is malformed or the range is reversed.
 */
export function toApiRange(from: string, to: string): { from: string; to: string } | null {
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) return null;
  const [fy, fm, fd] = from.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = to.split("-").map(Number) as [number, number, number];
  return { from: new Date(fy, fm - 1, fd).toISOString(), to: new Date(ty, tm - 1, td + 1).toISOString() };
}
