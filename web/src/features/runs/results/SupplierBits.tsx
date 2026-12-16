import { MapPinOffIcon } from "lucide-react";

import type { Meta, RiskFlag, VerificationStatus } from "@/api/types";
import { StatusBadge } from "@/components/common/StatusBadge";
import { formatDecimal } from "@/lib/format";
import { FOLLOW_UP_TONE, PRIORITY_GROUP_TONE, RISK_LEVEL_TONE, SUPPLIER_TYPE_TONE, TONE_CLASS, VERIFICATION_TONE } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { labelOf } from "@/meta/useMeta";

/** Vietnamese names for canonical/claim field keys; unknown keys fall back to the raw key. */
const FIELD_LABEL: Record<string, string> = {
  "1688.shop_url": "URL shop 1688", "1688.product_url": "URL sản phẩm làm bằng chứng", "1688.product_status": "Trạng thái khớp sản phẩm", "1688.product_match": "Bằng chứng sản phẩm", price_info: "Giá và MOQ theo sản phẩm",
  name: "Tên", legal_name: "Tên pháp lý", address: "Địa chỉ", phone: "Điện thoại", phones: "Điện thoại",
  website: "Website", uscc: "Mã USCC", wechat: "WeChat", wechat_ids: "WeChat", main_brands: "Sản phẩm / thương hiệu chính",
  brands: "Sản phẩm / thương hiệu", email: "Email", registry: "Đăng ký KD", company_name: "Tên công ty",
  wholesale_signals: "Dấu hiệu bán sỉ", wrong_form: "Nhắc brand cạnh máy móc / nguyên liệu / vỏ chai",
  legal_representative: "Người đại diện", registered_capital: "Vốn đăng ký",
};

export function fieldLabel(key: string): string {
  return FIELD_LABEL[key] ?? key;
}

export function TypeBadge({ meta, type }: { meta: Meta | undefined; type: string }) {
  return <StatusBadge tone={SUPPLIER_TYPE_TONE[type] ?? "neutral"}>{labelOf(meta, "supplier_type", type)}</StatusBadge>;
}

/** What an operator recognises a supplier by; internal keys (phone:+86…, nameaddr:…) are never shown. */
export function supplierName(s: { supplier_id: number; name: string | null; legal_name: string | null; website: string | null; phones: string[] }): string {
  return s.name ?? s.legal_name ?? s.website ?? s.phones[0] ?? `NCC #${s.supplier_id}`;
}

/** Proven to be outside the run's area (address, USCC region or phone area code). */
export function OutsideBadge() {
  return <StatusBadge tone="warning"><MapPinOffIcon aria-hidden className="size-3" />Ngoài khu vực</StatusBadge>;
}

export function NewBadge() {
  return <span className={cn("rounded px-1.5 py-px text-[0.6875rem] font-semibold uppercase tracking-wide", TONE_CLASS.new)}>Mới</span>;
}

export function VerificationChips({ meta, verification }: { meta: Meta | undefined; verification: Record<string, VerificationStatus> }) {
  const entries = Object.entries(verification);
  if (entries.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Xác minh">
      {entries.map(([field, status]) => (
        <li key={field} title={`${fieldLabel(field)}: ${labelOf(meta, "verification_status", status)}`}
          className={cn("rounded px-1.5 py-px text-[0.6875rem] font-medium whitespace-nowrap", TONE_CLASS[VERIFICATION_TONE[status] ?? "neutral"])}>
          {fieldLabel(field)}
          <span className="sr-only">: {labelOf(meta, "verification_status", status)}</span>
        </li>
      ))}
    </ul>
  );
}

const LEVELS: RiskFlag["level"][] = ["critical", "warning", "check", "note"];

export function RiskCounts({ meta, summary }: { meta: Meta | undefined; summary: Record<RiskFlag["level"], number> }) {
  const present = LEVELS.filter((level) => summary[level] > 0);
  if (present.length === 0) return <span className="text-xs text-muted-foreground">Không</span>;
  return (
    <ul className="flex flex-wrap gap-1">
      {present.map((level) => (
        <li key={level} className={cn("tabular rounded px-1.5 py-px text-xs font-semibold", TONE_CLASS[RISK_LEVEL_TONE[level] ?? "neutral"])}>
          {summary[level]} <span className="font-normal">{labelOf(meta, "flag_level", level).toLowerCase()}</span>
        </li>
      ))}
    </ul>
  );
}

/** Score with a thin bar so a column of scores reads at a glance (0–100 scale). */
export function ScoreCell({ score }: { score: number }) {
  const width = Math.max(0, Math.min(100, score));
  return (
    <div className="flex items-center justify-end gap-2">
      <span aria-hidden className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-muted sm:block">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${width}%` }} />
      </span>
      <span className="tabular w-10 text-right font-semibold">{formatDecimal(score)}</span>
    </div>
  );
}

/** Lead scoring group (A–D) with its meaning as the accessible name; nothing for an ungrouped lead. */
export function GroupChip({ meta, group }: { meta: Meta | undefined; group: string | null }) {
  if (!group) return null;
  return (
    <span role="img" title={labelOf(meta, "priority_group", group)} aria-label={labelOf(meta, "priority_group", group)}
      className={cn("tabular rounded px-1.5 py-px text-xs font-semibold", TONE_CLASS[PRIORITY_GROUP_TONE[group] ?? "neutral"])}>
      Nhóm {group}
    </span>
  );
}

export function FollowUpBadge({ meta, followUp }: { meta: Meta | undefined; followUp: string | null }) {
  if (!followUp) return null;
  return <StatusBadge tone={FOLLOW_UP_TONE[followUp] ?? "neutral"}>{labelOf(meta, "follow_up", followUp)}</StatusBadge>;
}
