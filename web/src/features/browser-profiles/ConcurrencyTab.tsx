import { Link } from "@tanstack/react-router";

import type { ConcurrencySlot } from "@/api/types";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { SLOT_STATE_TONE } from "@/lib/tones";
import { useMeta } from "@/meta/useMeta";

import { slotStateLabel } from "./labels";
import { PagesBar } from "./ProfileBits";
import { useConcurrency } from "./useBrowserProfiles";

/** Which profile is crawling which run/query right now (polled + profile.lease_changed events). */
export function ConcurrencyTab() {
  const slots = useConcurrency();
  if (slots.isPending) return <LoadingRows rows={3} />;
  if (slots.isError) return <ErrorState message={slots.error.message} onRetry={() => void slots.refetch()} />;
  if (slots.data.length === 0) {
    return <EmptyState title="Chưa có profile nào đang chạy" description="Khi một lần chạy dùng nguồn 1688, các profile đang thu thập sẽ hiện ở đây." />;
  }
  const crawling = slots.data.filter((s) => s.slot_state === "crawling").length;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground" aria-live="polite">
        <strong className="tabular text-foreground">{crawling}</strong> / {slots.data.length} profile đang thu thập.
      </p>
      <SlotsTable slots={slots.data} />
    </div>
  );
}

function SlotsTable({ slots }: { slots: ConcurrencySlot[] }) {
  const { data: meta } = useMeta();
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Profile đang chạy</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Profile</TableHead><TableHead scope="col">Máy chủ</TableHead>
            <TableHead scope="col">Trạng thái</TableHead><TableHead scope="col">Lần chạy</TableHead>
            <TableHead scope="col">Truy vấn</TableHead><TableHead scope="col">Bắt đầu</TableHead>
            <TableHead scope="col">Hôm nay</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {slots.map((s) => (
            <TableRow key={s.profile_id}>
              <TableCell className="max-w-56 whitespace-normal">
                <span className="font-medium">{s.profile_label}</span>
                <span className="block text-xs text-muted-foreground">{s.account_label}</span>
              </TableCell>
              <TableCell className="whitespace-nowrap">{s.host_id}</TableCell>
              <TableCell><StatusBadge tone={SLOT_STATE_TONE[s.slot_state] ?? "neutral"}>{slotStateLabel(meta, s.slot_state)}</StatusBadge></TableCell>
              <TableCell className="max-w-56 whitespace-normal">
                {s.run_id ? <Link to="/runs/$runId" params={{ runId: String(s.run_id) }} className="text-primary hover:underline">{s.run_label ?? `#${s.run_id}`}</Link> : "—"}
              </TableCell>
              <TableCell className="max-w-64 whitespace-normal" lang="zh">{s.query_text ?? "—"}</TableCell>
              <TableCell className="tabular whitespace-nowrap">{formatDateTime(s.started_at)}</TableCell>
              <TableCell><PagesBar today={s.pages_today} limit={s.pages_limit} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
