import type { BrowserProfileListItem, Meta } from "@/api/types";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { ProfileRowActions } from "./ProfileActions";
import { PagesBar, ProfileStatusBadge, RunningDot, SessionCell } from "./ProfileBits";

interface ProfilesTableProps {
  profiles: BrowserProfileListItem[];
  meta: Meta | undefined;
  onOpen: (id: number) => void;
}

export function ProfilesTable({ profiles, meta, onOpen }: ProfilesTableProps) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Profile trình duyệt 1688</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Profile</TableHead><TableHead scope="col">Máy chủ</TableHead>
            <TableHead scope="col">Trạng thái</TableHead><TableHead scope="col">Phiên 1688</TableHead>
            <TableHead scope="col">Hôm nay</TableHead><TableHead scope="col">Việc chờ</TableHead>
            <TableHead scope="col">Lỗi gần nhất</TableHead>
            <TableHead scope="col"><span className="sr-only">Thao tác</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {profiles.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="max-w-64 whitespace-normal">
                <button type="button" onClick={() => onOpen(p.id)} className="text-left font-medium text-primary underline-offset-2 hover:underline">
                  {p.label}
                </button>
                <span className="block text-xs text-muted-foreground">{p.account_label}</span>
              </TableCell>
              <TableCell className="whitespace-nowrap">{p.host_id}<span className="block"><RunningDot running={p.running} /></span></TableCell>
              <TableCell><ProfileStatusBadge meta={meta} status={p.status} /></TableCell>
              <TableCell><SessionCell ok={p.session_ok} checkedAt={p.session_checked_at} /></TableCell>
              <TableCell><PagesBar today={p.pages_today} limit={p.pages_limit} /></TableCell>
              <TableCell className="tabular">{p.open_task_count > 0 ? <strong className="text-[var(--tone-warning-fg)]">{p.open_task_count}</strong> : 0}</TableCell>
              <TableCell className="max-w-64 whitespace-normal text-xs text-muted-foreground">{p.last_error ?? "—"}</TableCell>
              <TableCell><ProfileRowActions profile={p} onOpen={() => onOpen(p.id)} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
