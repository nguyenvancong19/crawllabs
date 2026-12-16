import type {
  ClaimOut, ContactPointOut, EvidenceMeta, QueryLogItem, RiskFlag, SnapshotItem, SupplierDetail, SupplierHistoryItem, SupplierListItem,
  SupplierType, VerificationStatus,
} from "@/api/types";

const NAMES = [
  ["广州美妆供应链有限公司", "Guangzhou Meizhuang Supply Chain Co., Ltd."],
  ["白云区化妆品批发中心", null],
  ["广州雅丽贸易有限公司", "Guangzhou Yali Trading Co., Ltd."],
  ["兰蔻专柜货源总仓", null],
  ["广州花都日化分销", "Huadu Daily Chemical Distribution"],
  ["粤港美容品进出口", "Yuegang Beauty Import & Export"],
  ["天河区香水批发", null],
  ["广州悦颜生物科技", "Guangzhou Yueyan Biotech Co., Ltd."],
] as const;

const TYPES: SupplierType[] = ["wholesaler", "distributor", "trading", "supply_chain", "oem", "retail"];
const VERIFY: VerificationStatus[] = ["verified", "cross_checked", "unverified", "conflict"];

function pick<T>(items: readonly T[], index: number): T {
  return items[index % items.length]!;
}

/** Lead scoring (the shipped defaults): every fixture supplier has a group or is "not enough signs yet". */
const GROUPS = ["A", "B", "C", "A", "D", null] as const;
const FOLLOW_UP = { A: "ready", B: "need_contact", C: "need_check" } as const;
const CONTACT_TOTAL = { A: 70, B: 15, C: 45, D: 30 } as const;
const TAGS = [["wholesale", "multi_brand", "import_trading"], ["wholesale", "retail"], ["import_trading", "supply_chain"], ["wholesale", "dropshipping"]];

function makeSupplier(i: number): SupplierListItem {
  const [name, legal] = pick(NAMES, i);
  const score = Math.max(12, 92 - i * 2.7);
  const group = pick(GROUPS, i);
  return {
    supplier_id: 1000 + i,
    supplier_key: `sup-${1000 + i}`,
    name: i < NAMES.length ? name : `${name} ${Math.floor(i / NAMES.length) + 1}号`,
    legal_name: legal,
    supplier_type: pick(TYPES, i),
    type_reason: "Trang web mô tả 'bán sỉ mỹ phẩm chính hãng'.",
    score_total: Math.round(score * 10) / 10,
    shortlist_rank: i < 22 ? i + 1 : null,
    in_shortlist: i < 22,
    is_new: i % 4 === 1,
    dedup_conflict: i === 6,
    // Suppliers proven elsewhere never make the shortlist (scoring.shortlist.exclude_outside_region).
    region_status: i >= 22 && i % 7 === 5 ? "outside" : i % 5 === 3 ? "unknown" : "match",
    brands: i % 2 === 0 ? ["estee_lauder", "lancome"] : ["lancome"],
    address: "广州市白云区三元里大道 " + (100 + i) + " 号",
    phones: [`+86 20 8${(6000000 + i * 137).toString()}`],
    wechat_ids: i % 3 === 0 ? [`gz_beauty_${i}`] : [],
    website: i % 2 === 0 ? `https://supplier${i}.example.cn` : null,
    uscc: i % 3 === 2 ? null : `91440101MA5C${(1000 + i).toString()}X`,
    source_count: 1 + (i % 5),
    thumb_evidence_id: 500 + i,
    risk_summary: { critical: i % 9 === 4 ? 1 : 0, warning: i % 3 === 2 ? 1 : 0, check: i % 7 === 5 ? 1 : 0, note: i % 4 === 0 ? 1 : 0 },
    verification: { legal_name: pick(VERIFY, i), phone: pick(VERIFY, i + 1), address: pick(VERIFY, i + 2) },
    priority_group: group,
    follow_up: group && group !== "D" ? FOLLOW_UP[group] : null,
    contact_total: group ? CONTACT_TOTAL[group] : 0,
    business_tags: pick(TAGS, i),
  };
}

export const SUPPLIERS: SupplierListItem[] = Array.from({ length: 48 }, (_, i) => makeSupplier(i));

function claims(s: SupplierListItem): ClaimOut[] {
  const base = { collected_at: "2026-10-05T03:00:00Z", norm_value: null };
  return [
    { ...base, id: s.supplier_id * 10 + 1, field: "legal_name", raw_value: s.legal_name ?? s.name ?? "", quote: `公司名称：${s.name ?? ""}`, evidence_id: 700, source_group: "website", source_type: "website", url: s.website },
    { ...base, id: s.supplier_id * 10 + 2, field: "phone", raw_value: s.phones[0] ?? "", quote: `联系电话 ${s.phones[0] ?? ""}`, evidence_id: 701, source_group: "baidu", source_type: "serp_baidu", url: "https://www.baidu.com/s?wd=example" },
    { ...base, id: s.supplier_id * 10 + 3, field: "address", raw_value: s.address ?? "", quote: `地址：${s.address ?? ""}`, evidence_id: 700, source_group: "website", source_type: "website", url: s.website },
  ];
}

function riskFlags(s: SupplierListItem): RiskFlag[] {
  const flags: RiskFlag[] = [];
  if (s.risk_summary.critical) {
    flags.push({ rule_id: "fake_brand", level: "critical", message: "Nội dung nhắc tới hàng 'A货' (hàng nhái).", quote: "支持A货一件代发", url: s.website, evidence_id: 700, claim_id: null, computed: null });
  }
  if (s.risk_summary.warning) {
    flags.push({ rule_id: "no_license", level: "warning", message: "Không tìm thấy mã USCC trên các nguồn.", quote: null, url: null, evidence_id: null, claim_id: null, computed: { sources_checked: 3 } });
  }
  if (s.risk_summary.check) {
    flags.push({ rule_id: "PHONE_CONFLICT", level: "check", message: "SĐT khác nhau giữa các nguồn — xem đủ các số và nguồn, không tự chọn", quote: null, url: null, evidence_id: null, claim_id: null, computed: { phone: "conflict" } });
  }
  if (s.risk_summary.note) {
    flags.push({ rule_id: "new_domain", level: "note", message: "Tên miền đăng ký 4 tháng trước.", quote: "Registered: 2026-06-01", url: s.website, evidence_id: 701, claim_id: null, computed: null });
  }
  return flags;
}

function contacts(s: SupplierListItem): ContactPointOut[] {
  const source = (quote: string) => [{ url: s.website, group: s.website ? "site:example.cn" : "dir:huangye88.com", quote, collected_at: "2026-10-05T03:00:00Z" }];
  const own: ContactPointOut[] = s.priority_group === "B" ? [] : [{
    kind: "phone", value: s.phones[0] ?? "", owner: "company", provenance: "self_declared", confidence: "medium", claim_ids: [s.supplier_id * 10 + 2], sources: source(`联系电话：${s.phones[0] ?? ""}`),
  }];
  return [
    ...own,
    { kind: "phone", value: "+862011112222", owner: "organizer", provenance: "self_declared", confidence: "low", claim_ids: [], sources: source("组委会电话：020-11112222") },
    { kind: "address", value: s.address ?? "", owner: "company", provenance: "verified", confidence: "high", claim_ids: [s.supplier_id * 10 + 3], sources: source(`地址：${s.address ?? ""}`) },
  ];
}

export function supplierDetail(s: SupplierListItem): SupplierDetail {
  const claimList = claims(s);
  return {
    ...s,
    canonical: { name: s.name, legal_name: s.legal_name, address: s.address, phones: s.phones, website: s.website, uscc: s.uscc, main_brands: s.brands },
    claims: claimList,
    risk_flags: riskFlags(s),
    open_registry_task_id: null,
    registry_entry: null,
    contacts: contacts(s),
    contact_breakdown: {
      own_phone: { weight: 30, s: s.priority_group === "B" ? 0 : 1, points: s.priority_group === "B" ? 0 : 30, reason: s.priority_group === "B" ? "Chưa có SĐT của công ty" : `Có SĐT của công ty: ${s.phones[0] ?? ""}`, claim_ids: [] },
      wechat: { weight: 20, s: s.wechat_ids.length ? 1 : 0, points: s.wechat_ids.length ? 20 : 0, reason: s.wechat_ids.length ? `Có WeChat: ${s.wechat_ids[0]}` : "Chưa có WeChat", claim_ids: [] },
      contact_person: { weight: 15, s: 0, points: 0, reason: "Chưa có người liên hệ", claim_ids: [] },
      email: { weight: 10, s: 0, points: 0, reason: "Chưa có email", claim_ids: [] },
      website_or_shop: { weight: 15, s: s.website ? 1 : 0, points: s.website ? 15 : 0, reason: s.website ? `Có website: ${s.website}` : "Chưa có website / gian hàng", claim_ids: [] },
      address: { weight: 10, s: 1, points: 10, reason: `Có địa chỉ: ${s.address ?? ""}`, claim_ids: [] },
    },
    verification_detail: Object.fromEntries(
      Object.entries(s.verification).map(([field, status], i) => [
        field,
        { status, value: claimList[i]?.raw_value ?? null, claim_ids: [claimList[i]?.id ?? 0], source_groups: status === "unverified" ? ["website"] : ["website", "baidu"] },
      ]),
    ),
    score: {
      total: s.score_total,
      penalty: { per_warning: 5, warning_count: s.risk_summary.warning, points: -5 * s.risk_summary.warning },
      breakdown: {
        business_model: { weight: 25, s: 1, points: 25, reason: "Bán buôn / phân phối / thương mại, chuỗi cung ứng", claim_ids: [] },
        brand_portfolio: { weight: 20, s: 0.5, points: 10, reason: "Kinh doanh 2 thương hiệu quốc tế", claim_ids: [] },
        b2b_channel: { weight: 15, s: 1, points: 15, reason: "Có kênh khách hàng B2B / đại lý / cửa hàng", claim_ids: [] },
        logistics_scale: { weight: 15, s: 0.7, points: 10.5, reason: "Nhắc kho / chi nhánh / phân phối", claim_ids: [] },
        import_trade: { weight: 15, s: 0, points: 0, reason: "Chưa thấy dấu hiệu (không có nghĩa là không có)", claim_ids: [] },
        track_record: { weight: 10, s: 0.4, points: 4, reason: "Có mặt trên sàn / danh bạ B2B", claim_ids: [] },
      },
    },
  };
}

export const SUPPLIER_HISTORY: SupplierHistoryItem[] = [
  { run_id: 12, run_label: "Estée Lauder, Lancôme · Quảng Châu · #12", snapshot_seq: 3, score_total: 88.2, in_shortlist: true, supplier_type: "wholesaler", created_at: "2026-10-05T04:00:00Z" },
  { run_id: 11, run_label: "Lancôme · Quảng Châu · #11", snapshot_seq: 5, score_total: 81, in_shortlist: true, supplier_type: "wholesaler", created_at: "2026-10-03T13:40:00Z" },
];

const QUERY_STATUSES: QueryLogItem["status"][] = ["ok", "ok", "ok", "running", "error", "blocked", "pending", "waiting_human", "ok", "skipped"];

export const QUERY_LOG: QueryLogItem[] = Array.from({ length: 64 }, (_, i) => {
  const status = pick(QUERY_STATUSES, i);
  const reason = status === "error" ? "TIMEOUT" : status === "blocked" ? "CAPTCHA" : status === "waiting_human" ? "LOGIN_REQUIRED" : null;
  return {
    id: 9000 + i,
    query_text: `${pick(["雅诗兰黛", "兰蔻"], i)} ${pick(["批发", "一级代理", "货源", "供应链"], i)} 广州`,
    source: pick(["baidu", "bing_cn", "alibaba1688"], i),
    origin: i % 5 === 0 ? "extra_keyword" : "template",
    status,
    reason_code: reason,
    reason_detail: reason ? "Trang trả về thử thách xác minh." : null,
    attempts: status === "ok" ? 1 : 1 + (i % 3),
    result_count: status === "ok" ? 8 + (i % 12) : null,
    egress: i % 2 ? "proxy-gz-1" : "direct",
    last_ran_at: status === "pending" ? null : "2026-10-05T02:3" + (i % 10) + ":00Z",
    next_attempt_at: status === "error" ? "2026-10-05T03:00:00Z" : null,
  };
});

export function attemptsFor(item: QueryLogItem): NonNullable<QueryLogItem["attempt_log"]> {
  return Array.from({ length: item.attempts }, (_, n) => ({
    attempt_no: n + 1,
    status: n + 1 === item.attempts ? item.status : "error",
    reason_code: n + 1 === item.attempts ? item.reason_code : "TIMEOUT",
    reason_detail: null,
    result_count: n + 1 === item.attempts ? item.result_count : null,
    egress: item.egress,
    started_at: "2026-10-05T02:30:00Z",
    finished_at: "2026-10-05T02:30:12Z",
  }));
}

export const SNAPSHOTS: SnapshotItem[] = [
  { seq: 3, trigger: "incremental", is_final: false, request_id: null, created_at: "2026-10-05T04:00:00Z", counts: { suppliers: 57, shortlist: 22, new: 9, critical: 2 } },
  { seq: 2, trigger: "recompute", is_final: false, request_id: "7f2c4a0e-1d1a-4c55-9a62-2b0f4f1d0a11", created_at: "2026-10-05T03:20:00Z", counts: { suppliers: 41, shortlist: 18, new: 6, critical: 1 } },
  { seq: 1, trigger: "incremental", is_final: false, request_id: null, created_at: "2026-10-05T02:50:00Z", counts: { suppliers: 20, shortlist: 9, new: 20, critical: 1 } },
];

export function evidenceMeta(id: number): EvidenceMeta {
  return {
    id,
    url: "https://supplier0.example.cn/about",
    final_url: "https://supplier0.example.cn/about?lang=zh",
    http_status: 200,
    fetched_at: "2026-10-05T02:41:00Z",
    render_mode: id % 2 === 0 ? "browser" : "http",
    source_type: "website",
    upload_status: "uploaded",
    has_shot: id % 2 === 0,
  };
}

export const EVIDENCE_TEXT = "广州美妆供应链有限公司\n主营：雅诗兰黛、兰蔻 正品批发，一件代发。\n联系电话：+86 20 86000000\n地址：广州市白云区三元里大道 100 号";

export const EVIDENCE_HTML =
  "<!doctype html><meta charset=utf-8><body style='font-family:sans-serif;padding:16px'><h1>广州美妆供应链有限公司</h1><p>主营：雅诗兰黛、兰蔻 正品批发</p><script>alert('must not run')</script></body>";

export const EVIDENCE_SHOT =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='960' height='600'><rect width='100%' height='100%' fill='#eef2f6'/><rect x='0' y='0' width='960' height='64' fill='#147a70'/><text x='32' y='42' font-size='24' fill='white' font-family='sans-serif'>supplier0.example.cn</text><text x='32' y='140' font-size='32' fill='#202b3e' font-family='sans-serif'>广州美妆供应链有限公司</text><text x='32' y='190' font-size='20' fill='#526175' font-family='sans-serif'>雅诗兰黛 · 兰蔻 正品批发</text></svg>",
  );
