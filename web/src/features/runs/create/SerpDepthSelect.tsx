import { Label } from "@/components/ui/label";

import { DEFAULT_SERP_DEPTH } from "./create-run-schema";

const DEPTHS = [10, 20, 50, 100, 200, 300, 500, 700] as const;
/** Deeper searches are billed per 10 results: warn before they multiply the cost of every query. */
const COSTLY_FROM = 300;

function optionLabel(depth: number): string {
  const ratio = depth / DEFAULT_SERP_DEPTH;
  const cost = ratio === 1 ? "mặc định" : ratio < 1 ? "rẻ hơn" : `≈ ${ratio}× chi phí`;
  return `${depth === 700 ? "Tối đa của nguồn (700)" : `${depth} URL`} · ${cost}`;
}

export function SerpDepthSelect({ id, label, value, onChange, disabled }: {
  id: string; label: string; value: number; onChange: (value: number) => void; disabled?: boolean;
}) {
  const costly = value >= COSTLY_FROM;
  return <div className="space-y-2">
    <Label htmlFor={id}>{label}</Label>
    <select id={id} value={value} onChange={event => onChange(Number(event.target.value))} disabled={disabled}
      aria-describedby={costly ? `${id}-cost` : undefined} className="w-full rounded-md border bg-background p-2">
      {DEPTHS.map(depth => <option key={depth} value={depth}>{optionLabel(depth)}</option>)}
    </select>
    {costly && <p id={`${id}-cost`} className="text-xs text-[var(--tone-warning-fg)]">
      Mỗi truy vấn tốn khoảng {value / DEFAULT_SERP_DEPTH}× so với mặc định; trần ngân sách mỗi lần chạy có thể hết sau vài truy vấn.
    </p>}
  </div>;
}
