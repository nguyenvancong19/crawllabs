import { useQuery } from "@tanstack/react-query";
import { CheckCircle2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import { useId } from "react";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { components } from "@/api/schema";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatInt, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

import { runKeys } from "../keys";

export type QualityGate = components["schemas"]["QualityGateOut"];

/** Minimum length of the reason for sending a file that failed the gate (server rule too). */
export const MIN_OVERRIDE_CHARS = 20;

export function useQualityGate(runId: number, latestSeq: number | null) {
  return useQuery({
    queryKey: [...runKeys.qualityGate(runId), latestSeq] as const,
    queryFn: async () => unwrap(await api.GET("/api/v1/runs/{run_id}/quality-gate", { params: { path: { run_id: runId } } })),
    enabled: latestSeq !== null,
  });
}

const VERDICT = {
  pass: { title: "Đạt kiểm tra — có thể gửi khách", tone: "bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)]", Icon: CheckCircle2Icon },
  warn: { title: "Cần xem lại trước khi gửi khách", tone: "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]", Icon: TriangleAlertIcon },
  block: { title: "Chưa đạt — không gửi file này cho khách", tone: "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]", Icon: OctagonXIcon },
} as const;

interface PanelProps {
  gate: QualityGate | undefined;
  loading: boolean;
  failed: boolean;
  reason: string;
  onReason: (value: string) => void;
}

/** Pre-delivery checks: relevant share, Shortlist inside the area, no junk row. */
export function QualityGatePanel({ gate, loading, failed, reason, onReason }: PanelProps) {
  const id = useId();
  if (loading) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Đang kiểm tra chất lượng…</p>;
  if (failed) return <p className="text-sm text-muted-foreground">Không tải được kết quả kiểm tra chất lượng. Máy chủ vẫn kiểm tra khi tạo file.</p>;
  if (!gate) return null;
  const { title, tone, Icon } = VERDICT[gate.verdict];
  const reasonChars = reason.trim().length;
  const short = reasonChars < MIN_OVERRIDE_CHARS;
  const checks: Array<[string, string, boolean]> = [
    ["Longlist liên quan (cần ≥ 70%)", `${formatPercent(gate.relevant_share)} (${formatInt(gate.relevant)}/${formatInt(gate.longlist)})`, gate.relevant_share >= 0.7],
    ["Shortlist trong khu vực (cần ≥ 10)", formatInt(gate.shortlist_in_area), gate.shortlist_in_area >= 10],
    ["Dòng rác (cần 0)", formatInt(gate.junk.length), gate.junk.length === 0],
  ];
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 rounded-lg border p-3">
      <h3 id={`${id}-title`} className={cn("flex items-center gap-2 rounded-md px-2 py-1.5 text-sm font-semibold", tone)}>
        <Icon aria-hidden className="size-4 shrink-0" />{title}
      </h3>
      <ul className="space-y-1 text-sm">
        {checks.map(([label, value, ok]) => (
          <li key={label} className="flex justify-between gap-3">
            <span><span aria-hidden>{ok ? "✓" : "✗"}</span><span className="sr-only">{ok ? "Đạt: " : "Chưa đạt: "}</span> {label}</span>
            <span className={cn("tabular", !ok && "font-semibold")}>{value}</span>
          </li>
        ))}
      </ul>
      {gate.junk.length > 0 && (
        <p className="text-xs text-muted-foreground">Dòng rác: <span lang="zh">{gate.junk.slice(0, 5).map((j) => j.name).join(", ")}</span>{gate.junk.length > 5 ? "…" : ""}</p>
      )}
      {gate.verdict === "block" && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-reason`}>Lý do vẫn tạo file (tối thiểu {MIN_OVERRIDE_CHARS} ký tự, chỉ lưu nội bộ)</Label>
          <Textarea id={`${id}-reason`} rows={2} value={reason} onChange={(event) => onReason(event.target.value)}
            aria-required aria-invalid={short && reason.length > 0} aria-describedby={`${id}-reason-count`}
            placeholder="Ví dụ: bản nội bộ để rà soát, không gửi khách" />
          <p id={`${id}-reason-count`} className={cn("text-xs", short ? "text-muted-foreground" : "text-[var(--tone-success-fg)]")}>
            {formatInt(reasonChars)}/{MIN_OVERRIDE_CHARS} ký tự{short ? " — nút tạo file mở khi đủ" : ""}
          </p>
        </div>
      )}
    </section>
  );
}
