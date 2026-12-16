import { useState } from "react";

import type { Meta, QueryLogItem } from "@/api/types";
import { SafeExternalLink } from "@/components/common/SafeExternalLink";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { labelOf } from "@/meta/useMeta";

type SkippedUrl = NonNullable<QueryLogItem["skipped_urls"]>[number];
const PAGE_SIZE = 25;

/** Persistent URL failures remain visible after a query has moved on or completed. */
export function SkippedUrls({ items, meta }: { items: SkippedUrl[]; meta?: Meta }) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  if (!items.length) return null;
  return (
    <section aria-label="URL đã bỏ qua" className="space-y-3 rounded-xl border bg-card p-4">
      <h3 className="font-semibold">URL đã bỏ qua ({items.length})</h3>
      <p className="text-sm text-muted-foreground">Các URL dưới đây không xử lý được; hệ thống đã ghi lý do và chuyển sang URL hoặc truy vấn khác. CAPTCHA và yêu cầu đăng nhập đang chờ bạn xử lý được hiển thị trong Việc chờ người.</p>
      <div className="overflow-x-auto">
        <Table>
          <caption className="sr-only">Lý do bỏ qua từng URL</caption>
          <TableHeader><TableRow>
            <TableHead scope="col">URL</TableHead>
            <TableHead scope="col">Lý do không xử lý được</TableHead>
            <TableHead scope="col">HTTP</TableHead>
            <TableHead scope="col">Bỏ qua lúc</TableHead>
          </TableRow></TableHeader>
          <TableBody>{items.slice(0, limit).map((item, index) => (
            <TableRow key={`${item.url}:${item.skipped_at}:${index}`}>
              <TableCell className="max-w-80 whitespace-normal"><SafeExternalLink href={item.url} /></TableCell>
              <TableCell className="min-w-64 whitespace-normal">
                <p className="font-medium">{labelOf(meta, "reason_code", item.reason_code)}</p>
                <p className="text-sm text-muted-foreground">{item.reason_detail}</p>
              </TableCell>
              <TableCell>{item.http_status ?? "—"}</TableCell>
              <TableCell className="whitespace-nowrap">{formatDateTime(item.skipped_at)}</TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      </div>
      {items.length > limit && <Button type="button" variant="outline" onClick={() => setLimit((n) => n + PAGE_SIZE)}>Xem thêm URL đã bỏ qua</Button>}
    </section>
  );
}
