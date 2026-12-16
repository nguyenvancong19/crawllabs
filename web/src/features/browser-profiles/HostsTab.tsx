import { useId, useState } from "react";
import { toast } from "sonner";

import type { BrowserHostOut, Meta } from "@/api/types";
import { errorMessage } from "@/components/common/errors";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { HOST_STATUS_TONE } from "@/lib/tones";
import { useMeta } from "@/meta/useMeta";

import { hostStatusLabel } from "./labels";
import { useBrowserHosts, usePatchHostCapacity } from "./useBrowserProfiles";

const MIN_CAPACITY = 1;
const MAX_CAPACITY = 64;

/** Admin: browser-host containers, their load and how many profiles each may run at once. */
export function HostsTab() {
  const hosts = useBrowserHosts(true);
  const { data: meta } = useMeta();
  if (hosts.isPending) return <LoadingRows rows={2} />;
  if (hosts.isError) return <ErrorState message={hosts.error.message} onRetry={() => void hosts.refetch()} />;
  if (hosts.data.length === 0) {
    return (
      <EmptyState title="Chưa có máy chủ trình duyệt"
        description="Khởi động container browser-host (apps/browser-host) trên máy chủ rồi đăng ký bằng lệnh “sourcing hosts add”. Máy chủ sẽ tự báo trạng thái về đây." />
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Máy chủ trình duyệt</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Máy chủ</TableHead><TableHead scope="col">Trạng thái</TableHead>
            <TableHead scope="col">Đang chạy</TableHead><TableHead scope="col">Sức chứa</TableHead>
            <TableHead scope="col">Phiên bản</TableHead><TableHead scope="col">Liên lạc cuối</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{hosts.data.map((host) => <HostRow key={host.id} host={host} meta={meta} />)}</TableBody>
      </Table>
    </div>
  );
}

function HostRow({ host, meta }: { host: BrowserHostOut; meta: Meta | undefined }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const patch = usePatchHostCapacity();
  const value = draft ?? String(host.capacity);
  const parsed = Number(value);
  const valid = Number.isInteger(parsed) && parsed >= MIN_CAPACITY && parsed <= MAX_CAPACITY;
  const dirty = draft !== null && parsed !== host.capacity;

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || !dirty) return;
    patch.mutate({ hostId: host.id, capacity: parsed }, {
      onSuccess: () => { setDraft(null); toast.success(`Đã đổi sức chứa ${host.id} thành ${parsed}.`); },
      onError: (error) => toast.error(errorMessage(error)),
    });
  };

  return (
    <TableRow>
      <TableCell className="font-mono text-xs">{host.id}</TableCell>
      <TableCell><StatusBadge tone={HOST_STATUS_TONE[host.status] ?? "neutral"}>{hostStatusLabel(meta, host.status)}</StatusBadge></TableCell>
      <TableCell className="tabular">{host.running} / {host.capacity}</TableCell>
      <TableCell>
        <form onSubmit={save} className="flex items-start gap-2">
          <div className="grid gap-1">
            <label htmlFor={id} className="sr-only">Sức chứa của {host.id}</label>
            <Input id={id} type="number" inputMode="numeric" min={MIN_CAPACITY} max={MAX_CAPACITY} value={value}
              onChange={(e) => setDraft(e.target.value)} className="h-8 w-20" aria-invalid={!valid}
              aria-describedby={valid ? undefined : `${id}-err`} />
            {!valid && <span id={`${id}-err`} className="text-xs text-destructive">{MIN_CAPACITY}–{MAX_CAPACITY}</span>}
          </div>
          {dirty && <Button type="submit" size="sm" disabled={!valid || patch.isPending}>Lưu</Button>}
        </form>
      </TableCell>
      <TableCell className="text-xs">{host.version ?? "—"}</TableCell>
      <TableCell className="tabular whitespace-nowrap">{formatDateTime(host.last_seen_at)}</TableCell>
    </TableRow>
  );
}
