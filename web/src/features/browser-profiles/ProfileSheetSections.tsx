import { zodResolver } from "@hookform/resolvers/zod";
import type { ReactNode } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { toast } from "sonner";

import type { BrowserProfileDetail, ProfileLimits } from "@/api/types";
import { errorMessage } from "@/components/common/errors";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatDecimal, formatInt } from "@/lib/format";

import { LimitsFields } from "./LimitsFields";
import { editLimitsSchema, formToLimits, limitsToForm, type EditLimitsValues } from "./schemas";
import { useCookieSummary, usePatchProfile } from "./useBrowserProfiles";

export function SheetSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** Admin edit of the pace limits (PATCH {limits}). */
export function LimitsForm({ profile }: { profile: BrowserProfileDetail }) {
  const patch = usePatchProfile(profile.id);
  const form = useForm<EditLimitsValues>({
    resolver: zodResolver(editLimitsSchema),
    defaultValues: { limits: limitsToForm(profile.limits) },
  });
  const submit = form.handleSubmit((values) =>
    patch.mutate({ limits: formToLimits(values.limits) }, {
      onSuccess: (detail) => {
        form.reset({ limits: limitsToForm(detail.limits) });
        toast.success("Đã lưu giới hạn tốc độ.");
      },
      onError: (error) => toast.error(errorMessage(error)),
    }));
  return (
    <FormProvider {...form}>
      <form onSubmit={submit} noValidate className="grid gap-4">
        <LimitsFields hideLegend />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={patch.isPending || !form.formState.isDirty}>
            {patch.isPending && <Spinner />} Lưu giới hạn
          </Button>
          {form.formState.isDirty && (
            <Button type="button" size="sm" variant="ghost" onClick={() => form.reset()}>Hoàn tác</Button>
          )}
        </div>
      </form>
    </FormProvider>
  );
}

/** Operators see the limits but cannot change them. */
export function LimitsSummary({ limits }: { limits: ProfileLimits }) {
  const hours = limits.active_hours;
  const rows: Array<[string, string]> = [
    ["Số trang mỗi giờ", formatInt(limits.pages_per_hour)],
    ["Nghỉ giữa hai trang", `${formatDecimal(limits.delay_s[0])}–${formatDecimal(limits.delay_s[1])} giây`],
    ["Số shop tối đa mỗi truy vấn", formatInt(limits.max_shops_per_query)],
    ["Khung giờ chạy", hours ? `${hours.start.slice(0, 5)}–${hours.end.slice(0, 5)} (${hours.tz})` : "Cả ngày"],
  ];
  return <FactList rows={rows} />;
}

export function FactList({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="[overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SessionHistory({ entries }: { entries: BrowserProfileDetail["session_history"] }) {
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Chưa kiểm tra lần nào.</p>;
  return (
    <ol className="grid gap-2">
      {entries.map((entry) => (
        <li key={entry.checked_at} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm">
          <StatusBadge tone={entry.ok ? "success" : "danger"}>{entry.ok ? "Còn đăng nhập" : "Mất phiên"}</StatusBadge>
          <span className="tabular text-muted-foreground">{formatDateTime(entry.checked_at)}</span>
          {entry.note && <span className="w-full text-xs text-muted-foreground">{entry.note}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Admin: cookie counts per domain. Values are never sent by the API. */
export function CookieSummaryTable({ profileId }: { profileId: number }) {
  const summary = useCookieSummary(profileId, true);
  if (summary.isPending) return <p className="text-sm text-muted-foreground">Đang tải…</p>;
  if (summary.isError) return <p className="text-sm text-destructive">{summary.error.message}</p>;
  if (summary.data.total === 0) return <p className="text-sm text-muted-foreground">Chưa có cookie nào (chưa đăng nhập).</p>;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <caption className="sr-only">Số cookie theo tên miền</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Tên miền</TableHead><TableHead scope="col" className="text-right">Cookie</TableHead>
            <TableHead scope="col" className="text-right">HttpOnly</TableHead><TableHead scope="col" className="text-right">Theo phiên</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {summary.data.domains.map((d) => (
            <TableRow key={d.domain}>
              <TableCell className="font-mono text-xs">{d.domain}</TableCell>
              <TableCell className="tabular text-right">{formatInt(d.count)}</TableCell>
              <TableCell className="tabular text-right">{formatInt(d.http_only)}</TableCell>
              <TableCell className="tabular text-right">{formatInt(d.session)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">Tổng {formatInt(summary.data.total)} cookie. Chỉ hiện số lượng, không hiện giá trị.</p>
    </div>
  );
}
