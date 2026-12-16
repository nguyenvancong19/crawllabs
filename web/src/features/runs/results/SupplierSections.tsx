import { Link } from "@tanstack/react-router";
import { FileSearchIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { ClaimOut, ContactPointOut, Meta, RiskFlag, ScoreCriterion, SupplierDetail, SupplierHistoryItem } from "@/api/types";
import { SafeExternalLink } from "@/components/common/SafeExternalLink";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate, formatDecimal } from "@/lib/format";
import { CONTACT_CONFIDENCE_TONE, CONTACT_OWNER_TONE, RISK_LEVEL_TONE, VERIFICATION_TONE } from "@/lib/tones";
import { labelOf, useMeta } from "@/meta/useMeta";

import { fieldLabel, TypeBadge } from "./SupplierBits";

export function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const id = `sec-${title.replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="flex items-baseline gap-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {title}{count !== undefined && <span className="tabular text-xs font-normal">({count})</span>}
      </h3>
      {children}
    </section>
  );
}

export function EvidenceLink({ evidenceId, children = "Xem bằng chứng" }: { evidenceId: number | null; children?: ReactNode }) {
  if (evidenceId === null) return null;
  return (
    <Link to="/evidence/$evidenceId" params={{ evidenceId: String(evidenceId) }}
      className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
      <FileSearchIcon aria-hidden className="size-3.5" /> {children}
    </Link>
  );
}

function Quote({ children }: { children: string }) {
  return <blockquote lang="zh" className="border-l-2 border-primary/40 bg-muted/50 px-3 py-1.5 text-sm [overflow-wrap:anywhere]">{children}</blockquote>;
}

export function VerificationMatrix({ detail, meta }: { detail: SupplierDetail; meta: Meta | undefined }) {
  const rows = Object.entries(detail.verification_detail);
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">Chưa có trường nào được đối chiếu.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <caption className="sr-only">Ma trận xác minh</caption>
        <TableHeader>
          <TableRow><TableHead scope="col">Trường</TableHead><TableHead scope="col">Kết quả</TableHead><TableHead scope="col">Giá trị</TableHead><TableHead scope="col">Nhóm nguồn</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(([field, v]) => (
            <TableRow key={field}>
              <TableCell className="font-medium">{fieldLabel(field)}</TableCell>
              <TableCell><StatusBadge tone={VERIFICATION_TONE[v.status] ?? "neutral"}>{labelOf(meta, "verification_status", v.status)}</StatusBadge></TableCell>
              <TableCell className="max-w-56 whitespace-normal [overflow-wrap:anywhere]">{v.value ?? "—"}</TableCell>
              <TableCell className="whitespace-normal text-xs">{v.source_groups.join(", ") || "—"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const LEVEL_ORDER: Record<RiskFlag["level"], number> = { critical: 0, warning: 1, check: 2, note: 3 };

export function RiskFlags({ flags, meta }: { flags: RiskFlag[]; meta: Meta | undefined }) {
  if (flags.length === 0) return <p className="text-sm text-muted-foreground">Không có cờ rủi ro.</p>;
  const sorted = [...flags].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  return (
    <ul className="space-y-2">
      {sorted.map((flag, i) => (
        <li key={`${flag.rule_id}-${i}`} className="space-y-1.5 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={RISK_LEVEL_TONE[flag.level] ?? "neutral"}>{labelOf(meta, "flag_level", flag.level)}</StatusBadge>
            <span className="text-sm font-medium">{meta?.risk_rules[flag.rule_id]?.label ?? flag.rule_id}</span>
          </div>
          <p className="text-sm">{flag.message}</p>
          {flag.quote && <Quote>{flag.quote}</Quote>}
          <div className="flex flex-wrap items-center gap-3">
            <EvidenceLink evidenceId={flag.evidence_id} />
            {flag.url && <SafeExternalLink href={flag.url} className="text-xs">Trang gốc</SafeExternalLink>}
          </div>
        </li>
      ))}
    </ul>
  );
}

interface BreakdownScore {
  readonly total: number;
  readonly breakdown: Readonly<Record<string, ScoreCriterion>>;
  readonly penalty?: SupplierDetail["score"]["penalty"];
}

/** Weights are points out of 100 (scoring config), not ratios. Used for the potential and the contact score. */
export function ScoreBreakdown({ score, caption = "Chi tiết điểm" }: { score: BreakdownScore; caption?: string }) {
  const { data: meta } = useMeta();
  const rows = Object.entries(score.breakdown);
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Tiêu chí</TableHead><TableHead scope="col" className="text-right">Trọng số</TableHead>
            <TableHead scope="col" className="text-right">Điểm</TableHead><TableHead scope="col">Lý do</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(([key, c]) => (
            <TableRow key={key}>
              <TableCell className="font-medium">{labelOf(meta, "score_criterion", key)}</TableCell>
              <TableCell className="tabular text-right">{formatDecimal(c.weight)}</TableCell>
              <TableCell className="tabular text-right">{formatDecimal(c.points)}</TableCell>
              <TableCell className="min-w-48 whitespace-normal text-sm">{c.reason}</TableCell>
            </TableRow>
          ))}
          {score.penalty && score.penalty.points !== 0 && (
            <TableRow>
              <TableCell className="font-medium">Trừ điểm cảnh báo</TableCell>
              <TableCell className="tabular text-right text-xs text-muted-foreground">{score.penalty.warning_count} × {formatDecimal(score.penalty.per_warning)}</TableCell>
              <TableCell className="tabular text-right text-destructive">{formatDecimal(score.penalty.points)}</TableCell>
              <TableCell />
            </TableRow>
          )}
        </TableBody>
        <TableFooter>
          <TableRow><TableCell colSpan={2} className="font-semibold">Tổng</TableCell><TableCell className="tabular text-right font-semibold">{formatDecimal(score.total)}</TableCell><TableCell /></TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}

export function Claims({ claims, meta }: { claims: ClaimOut[]; meta: Meta | undefined }) {
  if (claims.length === 0) return <p className="text-sm text-muted-foreground">Chưa có thông tin trích xuất.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {claims.map((claim) => (
        <li key={claim.id} className="space-y-1.5 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-sm"><span className="text-muted-foreground">{fieldLabel(claim.field)}:</span> <strong className="[overflow-wrap:anywhere]">{claim.norm_value ?? claim.raw_value}</strong></span>
            <span className="text-xs text-muted-foreground">{labelOf(meta, "source_type", claim.source_type)} · {claim.source_group}</span>
          </div>
          <Quote>{claim.quote}</Quote>
          <div className="flex flex-wrap items-center gap-3">
            <EvidenceLink evidenceId={claim.evidence_id} />
            {claim.url && <SafeExternalLink href={claim.url} className="text-xs">Trang gốc</SafeExternalLink>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function History({ items, meta, currentRunId }: { items: SupplierHistoryItem[]; meta: Meta | undefined; currentRunId: number }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Lần đầu xuất hiện.</p>;
  return (
    <ul className="space-y-1.5">
      {items.map((h) => (
        <li key={`${h.run_id}-${h.snapshot_seq}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm">
          {h.run_id === currentRunId ? <span className="font-medium">{h.run_label} (lần này)</span> : (
            <Link to="/runs/$runId" params={{ runId: String(h.run_id) }} className="font-medium text-primary hover:underline">{h.run_label}</Link>
          )}
          <TypeBadge meta={meta} type={h.supplier_type} />
          <span className="tabular">Điểm {formatDecimal(h.score_total)}</span>
          {h.in_shortlist && <StatusBadge tone="success">Shortlist</StatusBadge>}
          <span className="tabular text-xs text-muted-foreground">#{h.snapshot_seq} · {formatDate(h.created_at)}</span>
        </li>
      ))}
    </ul>
  );
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** Every way to reach the supplier: who the number belongs to, how sure that is, and where it was seen. */
export function Contacts({ contacts, meta }: { contacts: readonly ContactPointOut[]; meta: Meta | undefined }) {
  if (contacts.length === 0) {
    return <p className="text-sm text-muted-foreground">Chưa tìm thấy liên hệ. Nhà cung cấp vẫn được giữ; trạng thái “Cần tìm liên hệ” cho biết cần tìm tiếp.</p>;
  }
  return (
    <ul className="divide-y rounded-lg border">
      {contacts.map((c) => (
        <li key={`${c.kind}-${c.value}`} className="space-y-1.5 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{labelOf(meta, "contact_kind", c.kind)}</span>
            <span className="tabular text-sm font-medium [overflow-wrap:anywhere]">{c.value}</span>
            <StatusBadge tone={CONTACT_OWNER_TONE[c.owner] ?? "neutral"}>{labelOf(meta, "contact_owner", c.owner)}</StatusBadge>
            <StatusBadge tone={CONTACT_CONFIDENCE_TONE[c.confidence] ?? "neutral"}>Tin cậy: {labelOf(meta, "contact_confidence", c.confidence).toLowerCase()}</StatusBadge>
            <span className="text-xs text-muted-foreground">{labelOf(meta, "contact_provenance", c.provenance)}</span>
          </div>
          <ul className="space-y-1">
            {c.sources.map((source, i) => (
              <li key={`${source.url ?? source.group}-${i}`} className="space-y-1 text-xs text-muted-foreground">
                <span className="flex flex-wrap items-center gap-2">
                  {source.url ? <SafeExternalLink href={source.url} className="text-xs">{hostOf(source.url) ?? source.group}</SafeExternalLink> : <span>{source.group}</span>}
                  <span className="tabular">{formatDate(source.collected_at)}</span>
                </span>
                {source.quote && <Quote>{source.quote}</Quote>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
