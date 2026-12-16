import { CheckCircle2Icon, PlayIcon, PlusIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ConfirmButton } from "@/components/common/ConfirmButton";
import { errorMessage } from "@/components/common/errors";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, formatInt } from "@/lib/format";

import {
  useAddProxies, useApproveProxy, useDeleteProxy, useProbeProxy, useProxies, useRevokeProxy, useSetWebsiteProxy, useWebsiteProxy,
  type Proxy, type WebsiteProxy,
} from "./useProxies";

const MIN_APPROVAL_CHARS = 5;

/** Outbound proxies (HĐ 6.4): add, test, record Bên A's approval, then use for website fetching. */
export function ProxiesPage() {
  const proxies = useProxies();
  const website = useWebsiteProxy();
  return (
    <div className="space-y-6">
      <PageHeader title="Proxy"
        description="Dùng khi trang nhà cung cấp chặn hoặc không trả lời IP ngoài Trung Quốc. Theo HĐ 6.4, proxy chỉ được bật sau khi thử thành công và có duyệt của Bên A. Trang CAPTCHA không bao giờ được thử lại qua proxy (HĐ 9.4)." />
      {website.data && proxies.data && (
        // Keyed by the saved choice: the form starts from it again after every save.
        <WebsiteProxyForm key={`${website.data.proxy_id}-${website.data.use}`} current={website.data} proxies={proxies.data} />
      )}
      <AddProxiesForm />
      {proxies.isPending ? <LoadingRows rows={3} /> : proxies.isError ? (
        <ErrorState message={proxies.error.message} onRetry={() => void proxies.refetch()} />
      ) : proxies.data.length === 0 ? (
        <EmptyState title="Chưa có proxy nào" description="Dán địa chỉ proxy ở mục “Thêm proxy” phía trên." />
      ) : <ProxyTable proxies={proxies.data} websiteLabel={website.data?.label ?? null} />}
    </div>
  );
}

function WebsiteProxyForm({ current, proxies }: { current: WebsiteProxy; proxies: readonly Proxy[] }) {
  const id = useId();
  const save = useSetWebsiteProxy();
  const [proxyId, setProxyId] = useState<string>(current.proxy_id === null ? "" : String(current.proxy_id));
  const [use, setUse] = useState<WebsiteProxy["use"]>(current.use);
  const enabled = proxies.filter((p) => p.enabled);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({ proxy_id: proxyId ? Number(proxyId) : null, use }, {
      onSuccess: (data) => toast.success(data.label ? `Tải trang dùng proxy “${data.label}”` : "Đã tắt proxy cho tải trang"),
      onError: (error) => toast.error(errorMessage(error)),
    });
  };
  return (
    <form onSubmit={submit} aria-labelledby={`${id}-title`} className="space-y-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${id}-title`} className="text-base font-semibold">Dùng cho tải trang website</h2>
        {current.label ? <StatusBadge tone="success">Đang dùng: {current.label}</StatusBadge> : <StatusBadge tone="neutral">Không dùng proxy</StatusBadge>}
      </div>
      <div className="grid gap-4 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-proxy`}>Proxy</Label>
          <select id={`${id}-proxy`} value={proxyId} onChange={(event) => setProxyId(event.target.value)}
            className="h-9 rounded-md border bg-background px-3 text-sm">
            <option value="">Không dùng proxy</option>
            {enabled.map((p) => <option key={p.id} value={p.id}>{p.label} · {p.country ?? "?"} · {p.url_masked}</option>)}
          </select>
          {enabled.length === 0 && <p className="text-xs text-muted-foreground">Chưa có proxy nào được duyệt: thêm, bấm “Thử”, rồi “Duyệt”.</p>}
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Khi nào đi qua proxy</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" name={`${id}-use`} value="fallback" checked={use === "fallback"} onChange={() => setUse("fallback")} className="mt-1" />
            <span><span className="font-medium">Khi cần</span> <span className="text-muted-foreground">— tải thẳng trước; chỉ trang bị chặn IP, hết thời gian chờ hoặc lỗi 403/503 mới đi qua proxy (khuyến nghị, tiết kiệm lưu lượng).</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" name={`${id}-use`} value="always" checked={use === "always"} onChange={() => setUse("always")} className="mt-1" />
            <span><span className="font-medium">Luôn luôn</span> <span className="text-muted-foreground">— mọi trang website đều đi qua proxy.</span></span>
          </label>
        </fieldset>
      </div>
      <p className="text-xs text-muted-foreground">Lưu sẽ tạo phiên bản cấu hình “Nguồn” mới; các lần chạy tạo sau đó dùng lựa chọn này.</p>
      <Button type="submit" disabled={save.isPending}>{save.isPending && <Spinner />} Lưu lựa chọn</Button>
    </form>
  );
}

function AddProxiesForm() {
  const id = useId();
  const add = useAddProxies();
  const [text, setText] = useState("");
  const [prefix, setPrefix] = useState("gz");
  const result = add.data;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    add.mutate({ text, label_prefix: prefix.trim() || "proxy" }, {
      onSuccess: (data) => { if (data.added > 0) setText(""); }, // never keep passwords on screen
      onError: (error) => toast.error(errorMessage(error)),
    });
  };
  return (
    <form onSubmit={submit} aria-labelledby={`${id}-title`} className="space-y-4 rounded-xl border bg-card p-5">
      <h2 id={`${id}-title`} className="text-base font-semibold">Thêm proxy</h2>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-text`}>Mỗi dòng một proxy</Label>
        <Textarea id={`${id}-text`} rows={4} value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} autoComplete="off"
          className="font-mono text-sm" placeholder={"http://user:matkhau@proxy.example.cn:8080\nproxy2.example.cn:3128:user:matkhau"} aria-describedby={`${id}-help`} />
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          Dạng <code>http://user:pass@host:port</code>, <code>https://…</code>, <code>socks5://host:port</code> hoặc <code>host:port:user:pass</code>. Mật khẩu được mã hóa và không bao giờ hiển thị lại.
        </p>
      </div>
      <div className="grid max-w-xs gap-1.5">
        <Label htmlFor={`${id}-prefix`}>Tiền tố tên</Label>
        <Input id={`${id}-prefix`} value={prefix} maxLength={30} onChange={(event) => setPrefix(event.target.value)} />
      </div>
      {result && (
        <div role="status" className="space-y-1 text-sm">
          <p className="flex items-center gap-1.5"><CheckCircle2Icon aria-hidden className="size-4 text-[var(--tone-success-fg)]" />Đã thêm {formatInt(result.added)} proxy. Bấm “Thử” để kiểm tra.</p>
          {result.errors.length > 0 && (
            <ul className="list-disc pl-5 text-destructive">
              {result.errors.map((e) => <li key={e.line}>Dòng {e.line}: {e.reason}</li>)}
            </ul>
          )}
        </div>
      )}
      <Button type="submit" disabled={add.isPending || !text.trim()}>{add.isPending ? <Spinner /> : <PlusIcon aria-hidden />} Thêm</Button>
    </form>
  );
}

const STATUS = { untested: ["neutral", "Chưa thử"], ok: ["success", "Hoạt động"], error: ["danger", "Lỗi"] } as const;

function ProxyTable({ proxies, websiteLabel }: { proxies: readonly Proxy[]; websiteLabel: string | null }) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Danh sách proxy</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Tên</TableHead>
            <TableHead scope="col">Địa chỉ</TableHead>
            <TableHead scope="col">Kiểm tra</TableHead>
            <TableHead scope="col">Duyệt (HĐ 6.4)</TableHead>
            <TableHead scope="col"><span className="sr-only">Thao tác</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {proxies.map((p) => <ProxyRow key={p.id} proxy={p} inUse={p.label === websiteLabel} />)}
        </TableBody>
      </Table>
    </div>
  );
}

function ProxyRow({ proxy, inUse }: { proxy: Proxy; inUse: boolean }) {
  const probe = useProbeProxy();
  const revoke = useRevokeProxy();
  const remove = useDeleteProxy();
  const [tone, label] = STATUS[proxy.status];
  const fail = (error: unknown) => toast.error(errorMessage(error));
  return (
    <TableRow>
      <TableCell className="font-medium">
        {proxy.label}
        {inUse && <div><StatusBadge tone="success">Dùng cho tải trang</StatusBadge></div>}
      </TableCell>
      <TableCell className="font-mono text-xs">{proxy.url_masked}</TableCell>
      <TableCell className="text-sm">
        <StatusBadge tone={tone}>{label}</StatusBadge>
        {proxy.status === "ok" && <div className="mt-1 text-xs text-muted-foreground">IP ra {proxy.exit_ip} · {proxy.country ?? "?"} · {proxy.latency_ms === null ? "—" : `${formatInt(proxy.latency_ms)} ms`}</div>}
        {proxy.status === "error" && <div className="mt-1 max-w-xs text-xs text-destructive">{proxy.last_error}</div>}
        {proxy.checked_at && <div className="text-xs text-muted-foreground">{formatDateTime(proxy.checked_at)}</div>}
      </TableCell>
      <TableCell className="text-sm">
        {proxy.enabled ? (
          <><StatusBadge tone="success">Đang bật</StatusBadge><div className="mt-1 max-w-xs text-xs text-muted-foreground">{proxy.approval_ref}{proxy.approved_by ? ` · ${proxy.approved_by}` : ""}</div></>
        ) : <StatusBadge tone="warning">{proxy.approval_ref ? "Đã thu hồi" : "Chưa duyệt"}</StatusBadge>}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="outline" disabled={probe.isPending} onClick={() => probe.mutate(proxy.id, { onError: fail })}>
            {probe.isPending ? <Spinner /> : <PlayIcon aria-hidden />} Thử
          </Button>
          {proxy.enabled ? (
            <ConfirmButton trigger="Thu hồi" title={`Thu hồi proxy “${proxy.label}”?`} confirmLabel="Thu hồi"
              description={inUse ? "Proxy đang dùng cho tải trang: các trang cần proxy sẽ đứng chờ cho tới khi chọn proxy khác." : "Proxy sẽ không được dùng nữa cho tới khi duyệt lại."}
              disabled={revoke.isPending} onConfirm={() => revoke.mutate(proxy.id, { onError: fail })} />
          ) : <ApproveDialog proxy={proxy} />}
          <ConfirmButton trigger="Xóa" title={`Xóa proxy “${proxy.label}”?`} confirmLabel="Xóa" destructive variant="ghost"
            description="Không hoàn tác được. Proxy đang dùng cho tải trang thì phải bỏ chọn trước."
            disabled={remove.isPending} onConfirm={() => remove.mutate(proxy.id, { onError: fail })} />
        </div>
      </TableCell>
    </TableRow>
  );
}

function ApproveDialog({ proxy }: { proxy: Proxy }) {
  const id = useId();
  const approve = useApproveProxy();
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState("");
  const tested = proxy.status === "ok";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    approve.mutate({ id: proxy.id, approvalRef: ref.trim() }, {
      onSuccess: () => { toast.success(`Đã bật proxy “${proxy.label}”`); setOpen(false); setRef(""); },
      onError: (error) => toast.error(errorMessage(error)),
    });
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" disabled={!tested} title={tested ? undefined : "Thử proxy thành công trước"}><ShieldCheckIcon aria-hidden /> Duyệt</Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Duyệt proxy “{proxy.label}”</DialogTitle>
            <DialogDescription>HĐ 6.4: chỉ bật proxy khi Bên A đã đồng ý. Ghi nơi Bên A duyệt để tra lại sau.</DialogDescription>
          </DialogHeader>
          <Alert><AlertDescription>IP ra {proxy.exit_ip} · {proxy.country ?? "?"} · {proxy.url_masked}</AlertDescription></Alert>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-ref`}>Tham chiếu duyệt</Label>
            <Input id={`${id}-ref`} value={ref} onChange={(event) => setRef(event.target.value)} maxLength={500} placeholder="Ví dụ: Email chị A 22/10/2026" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Hủy</Button>
            <Button type="submit" disabled={approve.isPending || ref.trim().length < MIN_APPROVAL_CHARS}>{approve.isPending && <Spinner />} Bật proxy</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
