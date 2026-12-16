/**
 * Export data + `export_columns.yaml` → sheet models (SAD 05 §5.11). Both the XLSX and the CSV
 * renderers consume these models, so the two formats always carry the same content.
 */
import { parseAddress, type GateSupplier } from "@sourcinghub/core";

import { evidenceLink, type LinkOptions } from "./links.ts";
import type { ColumnSpec, ExportConfig, ExportContact, ExportData, ExportFlag, ExportSupplier } from "./model.ts";

export interface Link {
  readonly text: string;
  readonly url: string;
}
export type Cell = string | number | boolean | Date | Link | null;

export type Tone = "critical" | "warning" | "note" | "new";

export interface TableModel {
  readonly title?: string;
  readonly columns: readonly ColumnSpec[];
  readonly rows: readonly (readonly Cell[])[];
  /** Optional per-row highlight (flag level, new supplier). */
  readonly tones?: readonly (Tone | null)[];
}

export interface SheetModel {
  readonly key: string;
  readonly label: string;
  readonly tables: readonly TableModel[];
}

const firstText = (value: unknown): string | null => {
  const item = Array.isArray(value) ? value[0] : value;
  return typeof item === "string" && item.trim() ? item : null;
};

const GATE_TITLES: Readonly<Record<string, string>> = {
  pass: "ĐẠT kiểm tra chất lượng",
  warn: "CẦN XEM LẠI trước khi gửi khách",
  block: "CHƯA ĐẠT — không gửi file này cho khách",
};

/** The quality gate result opens the guide, so nobody sends a failing file by mistake. */
function gateRows(data: ExportData): Cell[][] {
  const gate = data.qualityGate;
  if (!gate) return [];
  const summary = `Longlist liên quan ${Math.round(gate.relevantShare * 100)}% (${gate.relevant}/${gate.longlist}) · Shortlist trong khu vực ${gate.shortlistInArea} · dòng rác ${gate.junk.length}`;
  return [["Kiểm tra chất lượng", GATE_TITLES[gate.verdict] ?? gate.verdict], ["", summary], ...gate.reasons.map((reason): Cell[] => ["", reason]), ["", ""]];
}

/** Snapshot rows as the pre-delivery quality gate (core/quality-gate) reads them. */
export function gateSuppliersOf(suppliers: readonly ExportSupplier[]): GateSupplier[] {
  return suppliers.map((s) => ({
    name: supplierLabel(s),
    supplierType: s.supplierType,
    inShortlist: s.inShortlist,
    regionStatus: s.regionStatus,
    critical: s.flags.some((f) => f.level === "critical"),
    urls: s.sources.map((source) => source.url),
  }));
}

/** What a reader recognises a supplier by; internal keys (phone:+86…, nameaddr:…) are never shown. */
export function supplierLabel(s: ExportSupplier): string {
  const c = s.canonical;
  return firstText(c.name) ?? firstText(c.legal_name) ?? firstText(c.company_name) ?? firstText(c.website) ?? firstText(c.phone) ?? `NCC #${s.supplierId}`;
}

export const TYPE_LABELS: Readonly<Record<string, string>> = {
  wholesaler: "Bán sỉ",
  distributor: "Nhà phân phối / đại lý",
  trading: "Công ty thương mại",
  supply_chain: "Chuỗi cung ứng",
  oem: "Nhà máy / OEM",
  retail: "Bán lẻ",
  brand_owner: "Chủ thương hiệu",
  unrelated: "Không liên quan",
};
const VERIFICATION_LABELS: Readonly<Record<string, string>> = {
  verified: "Đã xác minh",
  cross_checked: "Đối chiếu ≥ 2 nguồn",
  unverified: "Chưa xác minh (1 nguồn)",
  conflict: "Mâu thuẫn",
};
const FIELD_LABELS: Readonly<Record<string, string>> = { legal_name: "Tên", phone: "SĐT", address: "Địa chỉ", uscc: "USCC" };
const LEVEL_LABELS: Readonly<Record<string, string>> = { critical: "Nghiêm trọng", warning: "Cảnh báo", check: "Cần kiểm tra", note: "Lưu ý" };
export const CRITERIA_LABELS: Readonly<Record<string, string>> = {
  type_match: "Đúng loại",
  legal_verified: "Pháp nhân",
  brand_mention: "Brand",
  crosscheck_level: "Đối chiếu",
  years_active: "Số năm",
  city_match: "Thành phố",
  business_model: "Mô hình kinh doanh",
  brand_portfolio: "Danh mục thương hiệu",
  b2b_channel: "Kênh B2B",
  logistics_scale: "Kho / quy mô",
  import_trade: "Nhập khẩu",
  track_record: "Lịch sử hoạt động",
  own_phone: "SĐT của công ty",
  wechat: "WeChat",
  contact_person: "Người liên hệ",
  email: "Email",
  website_or_shop: "Website / gian hàng",
  address: "Địa chỉ",
};
export const TAG_LABELS: Readonly<Record<string, string>> = {
  wholesale: "Bán buôn",
  multi_brand: "Phân phối nhiều thương hiệu",
  import_trading: "Thương mại / nhập khẩu",
  supply_chain: "Chuỗi cung ứng",
  retail: "Bán lẻ",
  dropshipping: "Dropshipping",
  oem_odm: "OEM / ODM",
  ecommerce_ops: "Vận hành TMĐT",
  brand_owner: "Chủ thương hiệu",
};
export const GROUP_LABELS: Readonly<Record<string, string>> = {
  A: "A · Tiềm năng cao, đã có liên hệ",
  B: "B · Tiềm năng cao, cần tìm liên hệ",
  C: "C · Có liên hệ, chưa đủ dấu hiệu quy mô",
  D: "D · Không phù hợp / rủi ro",
};
export const FOLLOW_UP_LABELS: Readonly<Record<string, string>> = {
  need_contact: "Cần tìm liên hệ",
  need_check: "Cần xác minh",
  ready: "Sẵn sàng liên hệ",
};
export const OWNER_LABELS: Readonly<Record<string, string>> = {
  company: "Của công ty",
  organizer: "Có thể của ban tổ chức triển lãm",
  platform: "Có thể của nền tảng",
  shared: "Dùng chung với công ty khác",
  listing: "Một trong nhiều số của trang danh sách",
};
const CONFIDENCE_LABELS: Readonly<Record<string, string>> = { high: "Cao", medium: "Trung bình", low: "Thấp" };
const PROVENANCE_LABELS: Readonly<Record<string, string>> = { verified: "Đã xác minh (≥ 2 nguồn / đăng ký)", self_declared: "Tự công bố" };
const CONTACT_KIND_LABELS: Readonly<Record<string, string>> = {
  phone: "SĐT", wechat: "WeChat", email: "Email", contact_person: "Người liên hệ", website: "Website", shop: "Gian hàng 1688",
  douyin: "Douyin", xiaohongshu: "Xiaohongshu", address: "Địa chỉ",
};
/** Contact kinds a buyer can open or message (besides calling or WeChat). */
const CHANNEL_KINDS = ["website", "shop", "douyin", "xiaohongshu"];
/** Column field names that differ from canonical record keys. */
const FIELD_ALIASES: Readonly<Record<string, string>> = { phones: "phone", wechat_ids: "wechat", emails: "email" };

function format(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(format).filter(Boolean).join("\n");
  if (typeof value === "object") return Object.entries(value as Record<string, unknown>).map(([k, v]) => `${k}: ${format(v)}`).join("\n");
  return String(value);
}

function canonicalAt(record: Readonly<Record<string, unknown>>, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) => (node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined), record);
}

function worstLevel(flags: readonly ExportFlag[]): Tone | null {
  for (const level of ["critical", "warning", "check", "note"] as const) if (flags.some((f) => f.level === level)) return level === "check" ? "note" : level;
  return null;
}

/** Company-owned values of these kinds; for legacy snapshots (no contact points) the canonical field. */
function ownContacts(s: ExportSupplier, kinds: readonly string[], fallback: string): string {
  if (!s.contacts) return format(canonicalAt(s.canonical, fallback));
  return s.contacts.filter((c) => kinds.includes(c.kind) && c.owner === "company").map((c) => c.value).join("\n");
}

const dayText = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Newest date any of the contact point's sources was collected. */
function freshness(c: ExportContact): string {
  const latest = c.sources.map((x) => x.collected_at).sort().at(-1);
  return latest ? dayText(latest) : "";
}

function explanation(breakdown: Readonly<Record<string, unknown>>): string {
  return Object.entries(breakdown)
    .filter(([name]) => name !== "penalty")
    .map(([name, c]) => {
      const criterion = c as { points: number; weight: number; reason: string };
      return `${CRITERIA_LABELS[name] ?? name} ${criterion.points}/${criterion.weight}: ${criterion.reason}`;
    })
    .concat(((p) => (p && p.points > 0 ? [`Trừ ${p.points} điểm (${p.warning_count} cảnh báo)`] : []))(breakdown.penalty as { points: number; warning_count: number } | undefined))
    .join("\n");
}

function cityOf(s: ExportSupplier): string {
  const address = canonicalAt(s.canonical, "address");
  return typeof address === "string" ? parseAddress(address).city ?? "" : "";
}

function supplierCell(field: string, s: ExportSupplier, data: ExportData, links: LinkOptions): Cell {
  switch (field) {
    case "rank":
      return s.rank;
    case "is_new":
      if (data.run.referenceList) return s.isNew ? "Mới" : "";
      // Nothing to compare with (Bên A has no list for this area): say where it was found.
      return s.regionStatus === "outside" ? "" : `Nguồn tìm được tại ${data.run.city}`;
    case "supplier_type":
      return TYPE_LABELS[s.supplierType] ?? s.supplierType;
    case "type_reason":
      return s.typeReason;
    case "verification":
      return Object.entries(s.verification)
        .map(([f, status]) => `${FIELD_LABELS[f] ?? f}: ${VERIFICATION_LABELS[status] ?? status}`)
        .join("\n");
    case "risk_flags":
      return s.flags.map((f) => `[${LEVEL_LABELS[f.level] ?? f.level}] ${f.message}`).join("\n");
    case "score_total":
      return s.scoreTotal;
    case "score_explanation":
      return explanation(s.breakdown);
    case "priority_group":
      return s.priorityGroup ? GROUP_LABELS[s.priorityGroup] ?? s.priorityGroup : s.contacts ? "Chưa đủ dấu hiệu" : "";
    case "follow_up":
      return s.followUp ? FOLLOW_UP_LABELS[s.followUp] ?? s.followUp : "";
    case "business_tags":
      return (s.businessTags ?? []).map((t) => TAG_LABELS[t] ?? t).join("\n");
    case "city":
      return cityOf(s);
    case "contact_score":
      return s.contactTotal ?? null;
    case "contact_explanation":
      return s.contactBreakdown ? explanation(s.contactBreakdown) : "";
    case "own_phones":
      return ownContacts(s, ["phone"], "phone");
    case "own_wechat":
      return ownContacts(s, ["wechat"], "wechat");
    case "channels":
      return s.contacts
        ? s.contacts.filter((c) => CHANNEL_KINDS.includes(c.kind)).map((c) => `${CONTACT_KIND_LABELS[c.kind] ?? c.kind}: ${c.value}`).join("\n")
        : format(canonicalAt(s.canonical, "website"));
    case "contact_sources":
      return (s.contacts ?? [])
        .filter((c) => c.kind !== "address" && c.sources[0]?.url)
        .map((c) => `${CONTACT_KIND_LABELS[c.kind] ?? c.kind} ${c.value}: ${c.sources[0]!.url}`)
        .join("\n");
    case "contact_confidence":
      return (s.contacts ?? [])
        .filter((c) => c.kind === "phone" || c.kind === "wechat" || c.kind === "email")
        .map((c) => `${c.value}: ${CONFIDENCE_LABELS[c.confidence] ?? c.confidence} · ${OWNER_LABELS[c.owner] ?? c.owner} · ${freshness(c)}`)
        .join("\n");
    case "sources": {
      const first = s.sources[0];
      if (!first) return "";
      return s.sources.length === 1
        ? { text: first.url, url: evidenceLink(first.evidenceId, links) }
        : { text: s.sources.map((x) => x.url).join("\n"), url: evidenceLink(first.evidenceId, links) };
    }
    case "brands": {
      const brands = canonicalAt(s.canonical, "brands");
      return Array.isArray(brands) ? brands.map((b) => data.brandNames[String(b)] ?? String(b)).join("\n") : format(brands);
    }
    default:
      return format(canonicalAt(s.canonical, FIELD_ALIASES[field] ?? field));
  }
}

function supplierTable(suppliers: readonly ExportSupplier[], data: ExportData, config: ExportConfig, links: LinkOptions): TableModel {
  const columns = config.supplier_columns.filter((c) => c.enabled);
  return {
    columns,
    rows: suppliers.map((s) => columns.map((c) => supplierCell(c.field, s, data, links))),
    tones: suppliers.map((s) => worstLevel(s.flags) ?? (s.isNew ? "new" : null)),
  };
}

const col = (label: string, width?: number, wrap = false): ColumnSpec => ({ field: label, label, wrap, ...(width && { width }) });

/** One row per way to reach a supplier, with who it belongs to and every page it was seen on. */
function contactsSheet(ranked: readonly ExportSupplier[]): TableModel {
  const rows: Cell[][] = [];
  const tones: (Tone | null)[] = [];
  for (const s of ranked) {
    for (const c of s.contacts ?? []) {
      rows.push([
        supplierLabel(s),
        s.priorityGroup ?? "",
        CONTACT_KIND_LABELS[c.kind] ?? c.kind,
        c.value,
        OWNER_LABELS[c.owner] ?? c.owner,
        PROVENANCE_LABELS[c.provenance] ?? c.provenance,
        CONFIDENCE_LABELS[c.confidence] ?? c.confidence,
        c.sources.map((x) => x.url ?? x.group).join("\n"),
        c.sources.map((x) => x.quote).join("\n"),
        freshness(c),
      ]);
      tones.push(c.owner === "company" ? null : "warning");
    }
  }
  return {
    columns: [col("Nhà cung cấp", 30, true), col("Nhóm", 6), col("Loại", 14), col("Giá trị", 26, true), col("Thuộc về", 24, true),
      col("Mức tin cậy nguồn", 22, true), col("Độ tin cậy", 12), col("Link nguồn", 44, true), col("Câu trích", 44, true), col("Ngày thu thập", 14)],
    rows,
    tones,
  };
}
const dateText = (d: Date | null) => (d ? d.toISOString().replace("T", " ").slice(0, 16) + " UTC" : "");

function guide(data: ExportData, config: ExportConfig, links: LinkOptions): TableModel[] {
  const r = data.run;
  const info: Cell[][] = [
    ...gateRows(data),
    ["Run", `#${r.id} · ${r.label}`],
    ["Brand", r.brands.map((b) => data.brandNames[b] ?? b).join(", ")],
    ["Thành phố", r.city],
    ["Loại supplier", r.supplierTypes.map((t) => TYPE_LABELS[t] ?? t).join(", ")],
    ["Trạng thái", r.status],
    ["Bắt đầu / kết thúc", `${dateText(r.startedAt)} → ${dateText(r.finishedAt)}`],
    ["Snapshot", `#${r.snapshotSeq} (${dateText(r.snapshotCreatedAt)})`],
    ["", "Bắt đầu từ sheet Shortlist. Longlist gồm mọi nhà cung cấp liên quan trong hoặc chưa rõ khu vực; nhà cung cấp chắc chắn ở nơi khác chỉ nằm ở sheet “Ngoài khu vực”."],
  ];
  const legend: Cell[][] = [
    ["Nghiêm trọng", "Có cờ mức nghiêm trọng (bị loại khỏi Shortlist)"],
    ["Cảnh báo", "Có cờ mức cảnh báo (trừ điểm)"],
    ["Lưu ý", "Chỉ có cờ mức lưu ý hoặc cần kiểm tra (không trừ điểm)"],
    ["Mới", r.referenceList
      ? `Không có trong danh sách đối chiếu “${r.referenceList.label}” (${r.referenceList.itemCount} mục) của Bên A`
      : `Chưa đối chiếu: Bên A chưa có danh sách nhà cung cấp đã biết, nên cột “Mới” ghi “Nguồn tìm được tại ${r.city}”; Bên A đánh dấu các bên đã biết trong file tổng hợp của đợt`],
  ];
  const columns = config.supplier_columns.filter((c) => c.enabled).map((c) => [c.label, c.field] as Cell[]);
  const statuses = Object.entries(VERIFICATION_LABELS).map(([k, v]) => [k, v] as Cell[]);
  const rules = Object.entries(data.riskRules).map(([id, rule]) => [id, `[${LEVEL_LABELS[rule.level] ?? rule.level}] ${rule.message}`] as Cell[]);
  const notes: Cell[][] = [
    [
      "Link bằng chứng",
      links.mode === "ui"
        ? "Mở bằng trình duyệt; giao diện web sẽ yêu cầu đăng nhập rồi hiển thị ảnh/trang gốc."
        : `Link có token đọc-only, hết hạn ${links.expiresAt ? dateText(links.expiresAt) : `sau ${config.format.signed_link_ttl_days} ngày`}; không chia sẻ ra ngoài.`,
    ],
    ["Font chữ Trung", `${config.format.cjk_font}; trên macOS Excel tự thay bằng PingFang SC.`],
  ];
  const kv = [col("Mục", 22), col("Nội dung", 90, true)];
  const lead = data.suppliers.some((s) => s.contacts);
  const groups: Cell[][] = [
    ...Object.values(GROUP_LABELS).map((label): Cell[] => [label.slice(0, 1), label.slice(4)]),
    ["Hai chỉ số", "Điểm tiềm năng (năng lực bán buôn) và Độ đầy đủ liên hệ (chỉ tính kênh của chính công ty) là hai điểm riêng. Thiếu giá, MOQ, tồn kho, pháp nhân hay liên hệ không làm loại nhà cung cấp."],
    ["Liên hệ", "Sheet “Liên hệ” liệt kê mọi SĐT / WeChat / email / kênh, ghi rõ thuộc về ai (công ty, ban tổ chức, nền tảng, dùng chung) và nguồn."],
  ];
  return [
    { title: "Thông tin lần chạy", columns: kv, rows: info },
    ...(lead ? [{ title: "Nhóm ưu tiên", columns: kv, rows: groups }] : []),
    { title: "Chú giải màu", columns: kv, rows: legend, tones: ["critical", "warning", "note", "new"] },
    { title: "Cột", columns: [col("Cột", 28), col("Trường", 40)], rows: columns },
    { title: "Trạng thái xác minh", columns: kv, rows: statuses },
    { title: "Mã cờ rủi ro", columns: kv, rows: rules },
    { title: "Ghi chú", columns: kv, rows: notes },
  ];
}

function evidenceSheet(data: ExportData, links: LinkOptions): TableModel {
  const names = new Map(data.suppliers.map((s) => [s.supplierId, supplierLabel(s)]));
  return {
    columns: [col("Supplier", 30), col("Trường", 16), col("Giá trị", 30, true), col("Câu trích", 48, true), col("URL nguồn", 40), col("Bằng chứng", 14), col("Loại nguồn", 12), col("Ngày thu thập", 18)],
    rows: data.claims.map((c) => [
      names.get(c.supplierId) ?? "",
      c.field,
      c.value,
      c.quote,
      c.url,
      { text: "Xem", url: evidenceLink(c.evidenceId, links) },
      c.sourceType,
      dateText(c.collectedAt),
    ]),
  };
}

function riskSheet(data: ExportData, links: LinkOptions): TableModel {
  const claims = new Map(data.claims.map((c) => [c.claimId, c]));
  const rows: Cell[][] = [];
  const tones: Tone[] = [];
  for (const s of data.suppliers) {
    for (const f of s.flags) {
      const claim = f.claimId === null ? undefined : claims.get(f.claimId);
      rows.push([
        supplierLabel(s),
        LEVEL_LABELS[f.level] ?? f.level,
        f.ruleId,
        f.message,
        claim ? { text: claim.url ?? "Xem", url: evidenceLink(claim.evidenceId, links) } : null,
        claim ? claim.quote : f.computed ? JSON.stringify(f.computed) : "",
      ]);
      tones.push(f.level === "check" ? "note" : f.level);
    }
  }
  return { columns: [col("Supplier", 30), col("Mức", 12), col("Mã", 20), col("Mô tả", 40, true), col("URL", 40), col("Căn cứ", 48, true)], rows, tones };
}

function humanTaskSheet(data: ExportData, links: LinkOptions): TableModel {
  const base = links.publicBaseUrl.replace(/\/+$/, "");
  return {
    columns: [col("Loại", 16), col("Đối tượng", 36), col("Lý do", 40, true), col("Trạng thái", 12), col("Hết hạn", 18), col("Link", 30)],
    rows: data.humanTasks.map((t) => [t.kind, t.subject, t.reason, t.status, dateText(t.expiresAt), { text: "Mở", url: `${base}/human-tasks?task=${t.id}` }]),
  };
}

function runConfigSheet(data: ExportData): TableModel {
  const r = data.run;
  const rows: Cell[][] = [
    ["run_id", r.id],
    ["brands", r.brands.join(", ")],
    ["city", r.city],
    ["supplier_types", r.supplierTypes.join(", ")],
    ["sources", r.sources.join(", ")],
    ["mode", r.mode],
    ["created_at", dateText(r.createdAt)],
    ["keyword_set_sha256", r.keywordSetSha256 ?? ""],
    ...r.configVersions.map((v) => [`config.${v.kind}`, `#${v.id} · ${v.sha256.slice(0, 12)}`] as Cell[]),
    ["llm_models", r.llmModels.join(", ") || "(không dùng LLM)"],
    ["extraction", r.llmModels.length > 0
      ? "LLM có kiểm tra câu trích + luật"
      : "Chỉ theo luật (chưa bật LLM): địa chỉ chỉ nhận khi có ≥ 2 cấp hành chính và tên đường/số nhà"],
  ];
  return { columns: [col("Khóa", 24), col("Giá trị", 80, true)], rows };
}

function discoverySheet(data: ExportData, tables: Readonly<Record<string, readonly ColumnSpec[]>> | undefined): TableModel[] {
  const pick = (name: string, fallback: ColumnSpec[]) => tables?.[name] ?? fallback;
  const queries = pick("queries", [col("source"), col("query_text"), col("last_ran_at"), col("status"), col("result_count"), col("reason"), col("attempts")]);
  const bySource = new Map<string, { run: number; total: number; ok: number }>();
  for (const q of data.queries) {
    const entry = bySource.get(q.source) ?? { run: 0, total: 0, ok: 0 };
    entry.total++;
    if (!["pending", "scheduled", "running"].includes(q.status)) entry.run++;
    if (q.status === "ok") entry.ok++;
    bySource.set(q.source, entry);
  }
  const queryValue = (field: string, q: ExportData["queries"][number]): Cell =>
    ({ source: q.source, query_text: q.queryText, last_ran_at: dateText(q.lastRanAt), status: q.status, result_count: q.resultCount, reason: q.reason, attempts: q.attempts })[field] ?? null;
  const summaryValue = (field: string, source: string, e: { run: number; total: number; ok: number }): Cell =>
    ({ source, queries_run_total: `${e.run}/${e.total}`, queries_ok: e.ok, suppliers: data.suppliersBySource[source] ?? 0 })[field] ?? null;
  const urlValue = (field: string, u: ExportData["urls"][number]): Cell =>
    ({
      url: u.url,
      source: u.source,
      query_text: u.queryText,
      fetch_status: u.fetchStatus,
      created_suppliers: u.createdSuppliers.join("\n"),
      updated_suppliers: u.updatedSuppliers.join("\n"),
    })[field] ?? null;
  const summary = pick("summary_by_source", [col("source"), col("queries_run_total"), col("queries_ok"), col("suppliers")]);
  const urls = pick("url_to_supplier", [col("url"), col("source"), col("query_text"), col("fetch_status"), col("created_suppliers"), col("updated_suppliers")]);
  return [
    { title: "Theo truy vấn / nguồn", columns: queries, rows: data.queries.map((q) => queries.map((c) => queryValue(c.field, q))) },
    { title: "Tổng hợp theo nguồn", columns: summary, rows: [...bySource].map(([source, e]) => summary.map((c) => summaryValue(c.field, source, e))) },
    { title: "URL → supplier", columns: urls, rows: data.urls.map((u) => urls.map((c) => urlValue(c.field, u))) },
  ];
}

export function buildSheets(data: ExportData, config: ExportConfig, links: LinkOptions): SheetModel[] {
  const ranked = [...data.suppliers].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || b.scoreTotal - a.scoreTotal || a.supplierKey.localeCompare(b.supplierKey));
  const builders: Record<string, () => TableModel[]> = {
    guide: () => guide(data, config, links),
    shortlist: () => [supplierTable(ranked.filter((s) => s.inShortlist), data, config, links)],
    // Each supplier is in one list: proven elsewhere → "Ngoài khu vực", never also in the Longlist.
    longlist: () => [supplierTable(ranked.filter((s) => s.regionStatus !== "outside"), data, config, links)],
    outside: () => [supplierTable(ranked.filter((s) => s.regionStatus === "outside"), data, config, links)],
    contacts: () => [contactsSheet(ranked.filter((s) => s.regionStatus !== "outside"))],
    evidence: () => [evidenceSheet(data, links)],
    risk: () => [riskSheet(data, links)],
    human_tasks: () => [humanTaskSheet(data, links)],
    run_config: () => [runConfigSheet(data)],
  };
  const sheets: SheetModel[] = config.sheets
    .filter((sheet) => sheet.enabled)
    .map((sheet) => ({
      key: sheet.key,
      label: sheet.label,
      tables: sheet.key === "discovery_log" ? discoverySheet(data, sheet.tables) : builders[sheet.key]!(),
    }));
  const products = api1688Products(data);
  if (products.rows.length) sheets.push({ key: "api_1688_products", label: "Sản phẩm 1688 API", tables: [products] });
  return sheets;
}

/** Keep price/MOQ per offer, never collapse the prices of different products into a supplier price. */
export function api1688Products(data: ExportData): TableModel {
  const rows: Cell[][] = [];
  const seen = new Set<string>();
  for (const claim of data.claims) {
    if (claim.sourceType !== "1688" || claim.field !== "price_info") continue;
    let value: Record<string, unknown>;
    try { value = JSON.parse(claim.value) as Record<string, unknown>; } catch { continue; }
    if (!value || typeof value !== "object" || !("moq" in value) || !("product_url" in value)) continue;
    const related = data.claims.filter(c => c.evidenceId === claim.evidenceId);
    const shop = related.find(c => c.field === "1688.shop_url")?.value ?? null;
    const title = related.find(c => c.field === "1688.product_match")?.value ?? claim.quote;
    const product = typeof value.product_url === "string" ? value.product_url : null;
    const fingerprint = JSON.stringify([claim.supplierId, product, title, value.price, value.moq]);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    const cell = (v: unknown): Cell => typeof v === "string" || typeof v === "number" ? v : null;
    rows.push([claim.supplierId, shop, product, title, cell(value.price), cell(value.moq), cell(value.currency), cell(value.unit), cell(value.tiers), "Nexscope", "Thông tin do API cung cấp; pháp nhân chưa được xác minh từ listing"]);
  }
  return { columns: ["Supplier ID", "URL shop", "URL sản phẩm", "Tên sản phẩm", "Giá", "MOQ", "Tiền tệ", "Đơn vị", "Giá theo lượng", "Nguồn", "Xác minh"].map((label, i) => ({ field: `api1688_${i}`, label, wrap: true, width: i === 1 || i === 2 ? 45 : 24 })), rows };
}
