import { formatUsd, formatUsdPrecise } from "@/lib/format";
import type { QueryCounts, RunStatus } from "@/api/types";
import type { Tone } from "@/lib/tones";

export type SegmentKey = "ok" | "error" | "blocked" | "skipped" | "waiting" | "running" | "pending";

export interface Segment {
  key: SegmentKey;
  label: string;
  tone: Tone;
  value: number;
  /** Share of the bar, 0–100. Sums to ≤ 100. */
  percent: number;
}

const ORDER: Array<{ key: SegmentKey; label: string; tone: Tone }> = [
  { key: "ok", label: "Thành công", tone: "success" },
  { key: "error", label: "Lỗi", tone: "danger" },
  { key: "blocked", label: "Bị chặn", tone: "orange" },
  { key: "skipped", label: "Đã bỏ qua", tone: "neutral" },
  { key: "waiting", label: "Chờ người", tone: "warning" },
  { key: "running", label: "Đang chạy", tone: "info" },
  { key: "pending", label: "Chưa chạy", tone: "neutral" },
];

const nonNegative = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Split explicit query status counts into segments, with a fallback for older API responses.
 */
export function querySegments(q: QueryCounts): Segment[] {
  const known = { ok: nonNegative(q.ok), error: nonNegative(q.error), blocked: nonNegative(q.blocked), skipped: nonNegative(q.skipped ?? 0), waiting: nonNegative(q.waiting), pending: nonNegative(q.pending) };
  const sum = known.ok + known.error + known.blocked + known.skipped + known.waiting + known.pending;
  const running = q.running === undefined ? Math.max(0, nonNegative(q.total) - sum) : nonNegative(q.running);
  const values: Record<SegmentKey, number> = { ...known, running };
  const denominator = Math.max(nonNegative(q.total), sum + running);
  return ORDER.map(({ key, label, tone }) => ({
    key, label, tone, value: values[key],
    percent: denominator === 0 ? 0 : Math.floor((values[key] / denominator) * 1000) / 10,
  }));
}

/** Queries actually concluded; waiting/running queries never count as success or completion. */
export function completionRatio(q: QueryCounts): number {
  const total = nonNegative(q.total);
  if (total === 0) return 0;
  const done = nonNegative(q.ok) + nonNegative(q.error) + nonNegative(q.blocked) + nonNegative(q.skipped ?? 0);
  return Math.min(1, done / total);
}

export function usdToVnd(usd: number, rate: number | undefined): number | null {
  return rate && Number.isFinite(usd) ? usd * rate : null;
}

const ACTIVE: ReadonlySet<RunStatus> = new Set(["queued", "running", "partial"]);

/** Runs that can still change (and can be cancelled). */
export function isActiveRun(status: RunStatus): boolean {
  return ACTIVE.has(status);
}

/** Unknown external fees must never look like a verified zero total. */
export function runCostLabel(p: {cost_usd:number; apify_cost?:{known_usd:number;pending_runs:number;unavailable_runs:number;reused_runs:number}}): string {
 const unknown=!!p.apify_cost && p.apify_cost.pending_runs+p.apify_cost.unavailable_runs>0;
 const amount=p.apify_cost ? formatUsdPrecise(p.cost_usd) : formatUsd(p.cost_usd);
 return unknown ? p.cost_usd>0 ? `${amount} (tạm tính)` : "Chưa đủ dữ liệu phí" : amount;
}
