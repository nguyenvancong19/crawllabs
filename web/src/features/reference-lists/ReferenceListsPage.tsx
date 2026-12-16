import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon, UploadIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { components } from "@/api/schema";
import { useAuth } from "@/auth/auth-context";
import { errorMessage } from "@/components/common/errors";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInt } from "@/lib/format";

type UploadResult = components["schemas"]["ReferenceListUploadResult"];
type ReferenceList = components["schemas"]["ReferenceListOut"];

const listsKey = ["reference-lists"] as const;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function useReferenceLists() {
  return useQuery({ queryKey: listsKey, queryFn: async () => unwrap(await api.GET("/api/v1/reference-lists")) });
}

function useUploadList() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (form: FormData) =>
      unwrap(await api.POST("/api/v1/reference-lists", { body: form as never, bodySerializer: () => form })),
    onSuccess: () => void client.invalidateQueries({ queryKey: listsKey }),
  });
}

function useActivateList() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (listId: number) => unwrap(await api.POST("/api/v1/reference-lists/{list_id}/activate", { params: { path: { list_id: listId } } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: listsKey }),
  });
}

/** Lists of suppliers the customer already knows: "Mới" means not on the list pinned by the run. */
export function ReferenceListsPage() {
  const { user } = useAuth();
  const canEdit = user?.role === "admin" || user?.role === "operator";
  const lists = useReferenceLists();
  return (
    <div className="space-y-6">
      <PageHeader title="Danh sách đối chiếu"
        description="Danh sách nhà cung cấp của bạn. Lần chạy mới dùng danh sách đang bật; nhà cung cấp không có trong danh sách được đánh dấu “Mới”." />
      {canEdit && <UploadForm />}
      {lists.isPending ? <LoadingRows rows={3} /> : lists.isError ? (
        <ErrorState message={lists.error.message} onRetry={() => void lists.refetch()} />
      ) : lists.data.length === 0 ? (
        <EmptyState title="Chưa có danh sách nào" description="Khi chưa có danh sách, cột “Mới” trong kết quả để trống (chưa đối chiếu)." />
      ) : <ListsTable lists={lists.data} canEdit={user?.role === "admin"} />}
    </div>
  );
}

function UploadForm() {
  const id = useId();
  const upload = useUploadList();
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState("");
  const [activate, setActivate] = useState(true);
  const [fileError, setFileError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setResult(null);
    if (!file || !/\.(csv|xlsx)$/i.test(file.name)) return setFileError("Chọn file .csv hoặc .xlsx.");
    if (file.size > MAX_FILE_BYTES) return setFileError("File tối đa 10 MB.");
    setFileError(null);
    const form = new FormData();
    form.append("label", label.trim());
    form.append("activate", String(activate));
    form.append("file", file);
    upload.mutate(form, { onSuccess: setResult });
  };

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border bg-card p-5" aria-labelledby={`${id}-title`} noValidate>
      <h2 id={`${id}-title`} className="text-base font-semibold">Tải danh sách mới</h2>
      <p className="text-sm text-muted-foreground">
        Dòng đầu là tiêu đề cột. Nhận các cột: Tên công ty, Shop 1688, Website, SĐT, WeChat, Mã số doanh nghiệp (USCC) — tiếng Việt, Trung hoặc Anh. Tối đa 20.000 dòng.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-file`}>File CSV / XLSX</Label>
          <Input id={`${id}-file`} type="file" accept=".csv,.xlsx" aria-invalid={!!fileError} aria-describedby={fileError ? `${id}-file-error` : undefined}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          {fileError && <p id={`${id}-file-error`} role="alert" className="text-sm text-destructive">{fileError}</p>}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-label`}>Tên danh sách</Label>
          <Input id={`${id}-label`} maxLength={100} placeholder="Mặc định: tên file" value={label} onChange={(event) => setLabel(event.target.value)} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={activate} onChange={(event) => setActivate(event.target.checked)} className="size-4" />
        Dùng danh sách này cho các lần chạy mới
      </label>
      {upload.isError && <Alert variant="destructive" role="alert"><AlertDescription>{errorMessage(upload.error)}</AlertDescription></Alert>}
      {result && <UploadReport result={result} />}
      <Button type="submit" disabled={upload.isPending}>{upload.isPending ? <Spinner /> : <UploadIcon aria-hidden />} Tải lên</Button>
    </form>
  );
}

function UploadReport({ result }: { result: UploadResult }) {
  return (
    <div role="status" className="space-y-1 rounded-lg bg-[var(--tone-success-bg)] p-3 text-sm text-[var(--tone-success-fg)]">
      <p className="flex items-center gap-1.5 font-medium"><CheckCircle2Icon aria-hidden className="size-4" />Đã lưu {formatInt(result.item_count)} giá trị đối chiếu.</p>
      {result.skipped_rows.length > 0 && (
        <details>
          <summary>{formatInt(result.skipped_rows.length)} dòng bị bỏ qua</summary>
          <ul className="mt-1 list-disc pl-5">
            {result.skipped_rows.slice(0, 50).map((row) => <li key={row.row}>Dòng {row.row}: {row.reason}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

function ListsTable({ lists, canEdit }: { lists: ReferenceList[]; canEdit: boolean }) {
  const activate = useActivateList();
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Danh sách đối chiếu đã tải</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Tên</TableHead>
            <TableHead scope="col" className="text-right">Số giá trị</TableHead>
            <TableHead scope="col">Ngày tải</TableHead>
            <TableHead scope="col">Trạng thái</TableHead>
            {canEdit && <TableHead scope="col"><span className="sr-only">Thao tác</span></TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {lists.map((list) => (
            <TableRow key={list.id}>
              <TableCell>
                <Dialog>
                  <DialogTrigger asChild>
                    <Button variant="link" className="px-0">{list.label}</Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle className="break-all">{list.label}</DialogTitle>
                      <DialogDescription>{formatInt(list.item_count)} giá trị đối chiếu</DialogDescription>
                    </DialogHeader>
                    <ReferenceItems listId={list.id} />
                  </DialogContent>
                </Dialog>
              </TableCell>
              <TableCell className="tabular text-right">{formatInt(list.item_count)}</TableCell>
              <TableCell className="tabular">{new Date(list.created_at).toLocaleDateString("vi-VN")}</TableCell>
              <TableCell>{list.is_active ? <StatusBadge tone="success">Đang dùng</StatusBadge> : <span className="text-muted-foreground">—</span>}</TableCell>
              {canEdit && (
                <TableCell className="text-right">
                  {!list.is_active && (
                    <Button size="sm" variant="outline" disabled={activate.isPending} onClick={() => activate.mutate(list.id)}>
                      {activate.isPending && activate.variables === list.id && <Spinner />} Dùng danh sách này
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {activate.isError && <p role="alert" className="p-3 text-sm text-destructive">{errorMessage(activate.error)}</p>}
    </div>
  );
}

const kinds = { name: "Tên công ty", shop: "Shop 1688", domain: "Website", phone: "Điện thoại", wechat: "WeChat", uscc: "USCC" };

function ReferenceItems({ listId }: { listId: number }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const page = useQuery({
    queryKey: [...listsKey, listId, cursor],
    queryFn: async () => unwrap(await api.GET("/api/v1/reference-lists/{list_id}/items", {
      params: { path: { list_id: listId }, query: { limit: 25, ...(cursor && { cursor }) } },
    })),
  });
  if (page.isPending) return <LoadingRows rows={3} />;
  if (page.isError) return <ErrorState message={page.error.message} onRetry={() => void page.refetch()} />;
  const next = page.data.next_cursor;
  return <>
    <dl key={cursor} className="max-h-[50svh] divide-y overflow-y-auto">
      {page.data.items.map(item => <div key={item.id} className="grid grid-cols-[6rem_1fr] gap-3 py-2 text-sm">
        <dt className="text-muted-foreground">{kinds[item.kind]}</dt>
        <dd className="break-all">{item.raw_value}</dd>
      </div>)}
    </dl>
    {(cursor || next) && <nav aria-label="Trang đối chiếu" className="flex items-center justify-between text-sm">
      <Button variant="outline" disabled={!cursor} onClick={() => setCursors(cursors.slice(0, -1))}>Trước</Button>
      Trang {cursors.length + 1}
      <Button variant="outline" disabled={!next} onClick={() => next && setCursors([...cursors, next])}>Sau</Button>
    </nav>}
  </>;
}
