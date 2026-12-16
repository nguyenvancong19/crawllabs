import { NexscopeCredentials } from "./NexscopeCredentials";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import type { Meta, SourceCredentialOut, SourceHealthOut } from "@/api/types";
import { useHasRole } from "@/auth/RequireRole";
import { errorMessage } from "@/components/common/errors";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRunEvents } from "@/features/events/useRunEvents";
import { formatDateTime, formatInt } from "@/lib/format";
import { CIRCUIT_TONE } from "@/lib/tones";
import { labelOf, useMeta } from "@/meta/useMeta";

import { sourceCredentialSchema, type SourceCredentialValues } from "./schemas";
import { isCredentialSource, useSetSourceCredentials, useSourceCredentials, useSourceHealth } from "./useSettings";

const CIRCUIT_LABEL: Record<SourceHealthOut["state"], string> = { closed: "Hoạt động", half_open: "Đang thử lại", open: "Tạm ngắt" };

export function SourcesSettingsPage() {
  const isAdmin = useHasRole("admin");
  const canOperate = useHasRole("operator");
  useRunEvents(); // source.degraded / recovered refresh the health table live
  return (
    <div className="space-y-8">
      <PageHeader title="Nguồn dữ liệu" description="Tài khoản API của nhà cung cấp SERP và tình trạng từng nguồn. Nguồn lỗi liên tiếp sẽ tự tạm ngắt rồi thử lại." />
      {isAdmin && <CredentialsSection />}
      {canOperate && <NexscopeCredentials />}
      <HealthSection />
    </div>
  );
}

function CredentialsSection() {
  const credentials = useSourceCredentials();
  return (
    <section aria-labelledby="cred-title" className="space-y-3">
      <h2 id="cred-title" className="text-lg font-semibold">Tài khoản API</h2>
      {credentials.isPending ? <LoadingRows rows={1} /> : credentials.isError ? (
        <ErrorState message={credentials.error.message} onRetry={() => void credentials.refetch()} />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {credentials.data.map((c) => <CredentialForm key={c.source} credential={c} />)}
        </div>
      )}
    </section>
  );
}

function CredentialForm({ credential }: { credential: SourceCredentialOut }) {
  const save = useSetSourceCredentials();
  const { register, handleSubmit, reset, setError, formState: { errors } } = useForm<SourceCredentialValues>({
    resolver: zodResolver(sourceCredentialSchema), defaultValues: { login: "", password: "" },
  });
  const id = `cred-${credential.source}`;
  const submit = handleSubmit((values) => {
    if (!isCredentialSource(credential.source)) {
      toast.error("Nguồn này chưa hỗ trợ lưu tài khoản.");
      return;
    }
    save.mutate({ source: credential.source, ...values }, {
      onSuccess: () => { toast.success(`Đã lưu tài khoản ${credential.label}`); reset({ login: "", password: "" }); },
      // Rejected accounts explain how to fix them: keep that next to the field, not only in a toast.
      onError: (error) => {
        const message = errorMessage(error);
        setError("password", { message });
        toast.error(message);
      },
    });
  });

  return (
    <form onSubmit={submit} noValidate className="space-y-4 rounded-xl border bg-card p-5" aria-labelledby={`${id}-title`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id={`${id}-title`} className="font-semibold">{credential.label}</h3>
          <p className="text-xs text-muted-foreground">Cập nhật: {formatDateTime(credential.updated_at)}</p>
        </div>
        <StatusBadge tone={credential.has_secret ? "success" : "warning"}>{credential.has_secret ? "Đã cấu hình" : "Chưa cấu hình"}</StatusBadge>
      </div>
      <p className="text-xs text-muted-foreground">
        Nhập <strong>API login</strong> và <strong>API password</strong> trong trang quản trị DataForSEO (không phải mật khẩu đăng nhập web).
        Mật khẩu không bao giờ được hiển thị lại.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-login`}>API login</Label>
          <Input id={`${id}-login`} autoComplete="off" spellCheck={false} aria-invalid={!!errors.login}
            aria-describedby={errors.login ? `${id}-login-error` : undefined} {...register("login")} />
          {errors.login && <p id={`${id}-login-error`} className="text-sm text-destructive">{errors.login.message}</p>}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-password`}>API password</Label>
          <Input id={`${id}-password`} type="password" autoComplete="new-password" aria-invalid={!!errors.password}
            aria-describedby={errors.password ? `${id}-password-error` : undefined} {...register("password")} />
          {errors.password && <p id={`${id}-password-error`} className="text-sm text-destructive">{errors.password.message}</p>}
        </div>
      </div>
      <Button type="submit" disabled={save.isPending}>{save.isPending && <Spinner />} {credential.has_secret ? "Thay tài khoản" : "Lưu tài khoản"}</Button>
    </form>
  );
}

function HealthSection() {
  const health = useSourceHealth();
  const { data: meta } = useMeta();
  return (
    <section aria-labelledby="health-title" className="space-y-3">
      <h2 id="health-title" className="text-lg font-semibold">Tình trạng nguồn</h2>
      {health.isPending ? <LoadingRows rows={3} /> : health.isError ? (
        <ErrorState message={health.error.message} onRetry={() => void health.refetch()} />
      ) : health.data.length === 0 ? <EmptyState title="Chưa có dữ liệu tình trạng" /> : <HealthTable rows={health.data} meta={meta} />}
    </section>
  );
}

function HealthTable({ rows, meta }: { rows: SourceHealthOut[]; meta: Meta | undefined }) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card" aria-live="polite">
      <Table>
        <caption className="sr-only">Tình trạng từng nguồn và tên miền</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Nguồn / tên miền</TableHead>
            <TableHead scope="col">Trạng thái</TableHead>
            <TableHead scope="col" className="text-right">Lỗi liên tiếp</TableHead>
            <TableHead scope="col">Lý do gần nhất</TableHead>
            <TableHead scope="col">Ngắt từ</TableHead>
            <TableHead scope="col">Thử lại lúc</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key}>
              <TableCell className="font-medium">{row.label}<span className="block text-xs font-normal text-muted-foreground">{row.key}</span></TableCell>
              <TableCell><StatusBadge tone={CIRCUIT_TONE[row.state] ?? "neutral"}>{CIRCUIT_LABEL[row.state]}</StatusBadge></TableCell>
              <TableCell className="tabular text-right">{formatInt(row.consecutive_failures)}</TableCell>
              <TableCell>{row.last_reason ? labelOf(meta, "reason_code", row.last_reason) : "—"}</TableCell>
              <TableCell className="tabular whitespace-nowrap">{formatDateTime(row.opened_at)}</TableCell>
              <TableCell className="tabular whitespace-nowrap">{formatDateTime(row.open_until)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
