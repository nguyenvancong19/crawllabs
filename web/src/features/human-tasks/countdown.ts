import { useEffect, useState } from "react";

const MINUTE_MS = 60_000;

/**
 * Minute-granular remaining time ("còn 12 phút", "còn 1 giờ 5 phút", "còn dưới 1 phút").
 * Minute granularity keeps aria-live regions quiet: the text only changes once a minute.
 */
export function formatRemaining(deadline: string | null | undefined, now: number): string {
  if (!deadline) return "không giới hạn";
  const ms = Date.parse(deadline) - now;
  if (Number.isNaN(ms)) return "—";
  if (ms <= 0) return "đã hết hạn";
  if (ms < MINUTE_MS) return "còn dưới 1 phút";
  const minutes = Math.floor(ms / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `còn ${minutes} phút`;
  return rest === 0 ? `còn ${hours} giờ` : `còn ${hours} giờ ${rest} phút`;
}

export function isPast(deadline: string | null | undefined, now: number): boolean {
  return !!deadline && Date.parse(deadline) <= now;
}

/** Current time, refreshed every `intervalMs` (default 15 s) for countdowns. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
