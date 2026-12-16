import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

interface StatTileProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  emphasis?: boolean;
  className?: string;
}

/** Number-first tile: the value dominates, the label explains, the hint adds context. */
export function StatTile({ label, value, hint, emphasis, className }: StatTileProps) {
  return (
    <div className={cn("rounded-xl border bg-card px-4 py-3", emphasis && "border-primary/30 bg-accent/40", className)}>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="tabular mt-1 text-2xl font-semibold leading-tight">{value}</dd>
      {hint && <dd className="tabular mt-0.5 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}
