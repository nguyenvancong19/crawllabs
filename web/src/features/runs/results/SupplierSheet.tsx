import { getRouteApi } from "@tanstack/react-router";
import { GitMergeIcon } from "lucide-react";

import type { Meta, SupplierDetail } from "@/api/types";
import { ErrorState, LoadingRows } from "@/components/common/QueryState";
import { isSafeHttpUrl, SafeExternalLink } from "@/components/common/SafeExternalLink";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDecimal } from "@/lib/format";
import { labelOf, useMeta } from "@/meta/useMeta";

import { FollowUpBadge, GroupChip, NewBadge, OutsideBadge, supplierName, RiskCounts, TypeBadge, fieldLabel } from "./SupplierBits";
import { Claims, Contacts, EvidenceLink, History, RiskFlags, ScoreBreakdown, Section, VerificationMatrix } from "./SupplierSections";
import { useSupplierDetail, useSupplierHistory } from "./useResults";

const routeApi = getRouteApi("/_auth/runs/$runId");

/** Supplier detail as a side sheet; `?supplier=<id>` in the URL opens it, so it can be linked. */
export function SupplierSheet({ runId }: { runId: number }) {
  const { supplier } = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const close = () => void navigate({ search: (prev) => ({ ...prev, supplier: undefined }) });
  const detail = useSupplierDetail(runId, supplier);

  return (
    <Sheet open={supplier !== undefined} onOpenChange={(open) => { if (!open) close(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
        {detail.isPending ? (
          <>
            <SheetHeader><SheetTitle>Đang tải nhà cung cấp…</SheetTitle><SheetDescription className="sr-only">Đang tải</SheetDescription></SheetHeader>
            <div className="px-4"><LoadingRows rows={6} /></div>
          </>
        ) : detail.isError ? (
          <>
            <SheetHeader><SheetTitle>Không tải được</SheetTitle><SheetDescription className="sr-only">Lỗi</SheetDescription></SheetHeader>
            <div className="px-4"><ErrorState message={detail.error.message} onRetry={() => void detail.refetch()} /></div>
          </>
        ) : <SupplierBody detail={detail.data} runId={runId} />}
      </SheetContent>
    </Sheet>
  );
}

function SupplierBody({ detail, runId }: { detail: SupplierDetail; runId: number }) {
  const { data: meta } = useMeta();
  const history = useSupplierHistory(detail.supplier_id);
  return (
    <>
      <SheetHeader className="gap-2 border-b pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <GroupChip meta={meta} group={detail.priority_group} />
          <FollowUpBadge meta={meta} followUp={detail.follow_up} />
          <TypeBadge meta={meta} type={detail.supplier_type} />
          {detail.in_shortlist && <StatusBadge tone="success">Shortlist #{detail.shortlist_rank ?? "—"}</StatusBadge>}
          {detail.is_new && <NewBadge />}
          {detail.region_status === "outside" && <OutsideBadge />}
          {detail.dedup_conflict && <StatusBadge tone="orange"><GitMergeIcon aria-hidden className="size-3" />Nghi trùng</StatusBadge>}
        </div>
        <SheetTitle className="text-xl [overflow-wrap:anywhere]" lang="zh">{supplierName(detail)}</SheetTitle>
        <SheetDescription className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {detail.legal_name && <span lang="zh">{detail.legal_name}</span>}
          <span className="tabular"><strong className="text-2xl text-foreground">{formatDecimal(detail.score_total)}</strong> {detail.contact_total === null ? "điểm" : "điểm tiềm năng"}</span>
          {detail.contact_total !== null && <span className="tabular"><strong className="text-foreground">{formatDecimal(detail.contact_total)}</strong>/100 độ đầy đủ liên hệ</span>}
          <span>{detail.source_count} nguồn</span>
        </SheetDescription>
        {detail.business_tags.length > 0 && (
          <p className="text-xs text-muted-foreground">Mô hình kinh doanh: {detail.business_tags.map((tag) => labelOf(meta, "business_tag", tag)).join(" · ")}</p>
        )}
        <RiskCounts meta={meta} summary={detail.risk_summary} />
        <p className="text-xs text-muted-foreground">Phân loại: {detail.type_reason}</p>
      </SheetHeader>
      <div className="space-y-6 px-4 pb-8">
        {detail.contacts && <Section title="Liên hệ" count={detail.contacts.length}><Contacts contacts={detail.contacts} meta={meta} /></Section>}
        <Section title="Thông tin chuẩn hóa"><Canonical detail={detail} /></Section>
        <Section title="Xác minh"><VerificationMatrix detail={detail} meta={meta} /></Section>
        <Section title="Cờ rủi ro" count={detail.risk_flags.length}><RiskFlags flags={detail.risk_flags} meta={meta} /></Section>
        <Section title={detail.contact_breakdown ? "Điểm tiềm năng" : "Chi tiết điểm"}><ScoreBreakdown score={detail.score} /></Section>
        {detail.contact_breakdown && detail.contact_total !== null && (
          <Section title="Độ đầy đủ liên hệ">
            <ScoreBreakdown score={{ total: detail.contact_total, breakdown: detail.contact_breakdown }} caption="Độ đầy đủ liên hệ" />
          </Section>
        )}
        <Section title="Bằng chứng trích dẫn" count={detail.claims.length}><Claims claims={detail.claims} meta={meta} /></Section>
        <Section title="Lịch sử qua các lần chạy">
          {history.isPending ? <LoadingRows rows={2} /> : history.isError ? <p className="text-sm text-destructive">{history.error.message}</p>
            : <History items={history.data} meta={meta} currentRunId={runId} />}
        </Section>
        {detail.thumb_evidence_id !== null && <EvidenceLink evidenceId={detail.thumb_evidence_id}>Ảnh chụp trang chính</EvidenceLink>}
      </div>
    </>
  );
}

function renderValue(value: unknown, meta: Meta | undefined, key: string) {
  if (value === null || value === undefined || value === "") return <span className="text-muted-foreground">—</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-muted-foreground">—</span>;
    const items = key.includes("brand") ? value.map((v) => typeof v === "string" && v.startsWith("product:") ? v.slice(8) : meta?.brands.find((b) => b.key === v)?.name_en ?? String(v)) : value.map(String);
    return items.join(", ");
  }
  if (typeof value === "string" && isSafeHttpUrl(value)) return <SafeExternalLink href={value} />;
  if (typeof value === "object") return <code className="text-xs [overflow-wrap:anywhere]">{JSON.stringify(value)}</code>;
  return String(value);
}

function Canonical({ detail }: { detail: SupplierDetail }) {
  const { data: meta } = useMeta();
  const entries = Object.entries(detail.canonical);
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Chưa có.</p>;
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{fieldLabel(key)}</dt>
          <dd className="[overflow-wrap:anywhere]" lang="zh">{renderValue(value, meta, key)}</dd>
        </div>
      ))}
    </dl>
  );
}
