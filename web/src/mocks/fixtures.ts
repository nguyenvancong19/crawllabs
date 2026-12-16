import type { Meta, RegionItem, RunListItem, TokenResponse, UserOut } from "@/api/types";

export const MOCK_PASSWORD = "matkhau-dev";

export const USERS: Record<string, UserOut> = {
  "admin@example.com": { id: 1, email: "admin@example.com", role: "admin", is_active: true, created_at: "2026-10-01T00:00:00Z" },
  "operator@example.com": { id: 2, email: "operator@example.com", role: "operator", is_active: true, created_at: "2026-10-01T00:00:00Z" },
  "viewer@example.com": { id: 3, email: "viewer@example.com", role: "viewer", is_active: true, created_at: "2026-10-01T00:00:00Z" },
};

export function tokenFor(user: UserOut): TokenResponse {
  return { access_token: `mock.${user.id}.${Date.now()}`, token_type: "bearer", expires_in: 900, user };
}

const progress = (ok: number, total: number, suppliers: number, shortlist: number, cost: number) => ({
  queries: { total, ok, error: 1, blocked: 2, waiting: total - ok - 3 > 0 ? 2 : 0, pending: Math.max(0, total - ok - 5) },
  suppliers,
  shortlist,
  snapshot_seq: suppliers ? 3 : null,
  cost_usd: cost,
});

export const RUNS: RunListItem[] = [
  {
    id: 12, label: "Estée Lauder, Lancôme · Quảng Châu · #12", status: "partial", has_open_human_task: true,
    archived_at: null, brand_keys: ["estee_lauder", "lancome"], city_key: "guangzhou", supplier_types: ["wholesaler", "trading"],
    mode: "realtime", created_at: "2026-10-05T02:10:00Z", started_at: "2026-10-05T02:10:05Z", finished_at: null,
    progress: progress(61, 90, 57, 22, 0.84),
  },
  {
    id: 11, label: "Lancôme · Quảng Châu · #11", status: "completed", has_open_human_task: false, archived_at: null,
    brand_keys: ["lancome"], city_key: "guangzhou", supplier_types: ["distributor"], mode: "batch",
    created_at: "2026-10-03T08:00:00Z", started_at: "2026-10-03T08:00:04Z", finished_at: "2026-10-03T13:40:00Z",
    progress: progress(60, 60, 41, 18, 0.52),
  },
  {
    id: 10, label: "Estée Lauder · Quảng Châu · #10", status: "failed", has_open_human_task: false, archived_at: null,
    brand_keys: ["estee_lauder"], city_key: "guangzhou", supplier_types: ["wholesaler"], mode: "realtime",
    created_at: "2026-10-02T01:00:00Z", started_at: "2026-10-02T01:00:03Z", finished_at: "2026-10-02T01:04:00Z",
    progress: progress(3, 30, 0, 0, 0.02),
  },
];

export const META: Meta = {
  brands: [
    { key: "estee_lauder", name_cn: "雅诗兰黛", name_en: "Estée Lauder" },
    { key: "lancome", name_cn: "兰蔻", name_en: "Lancôme" },
    { key: "shiseido", name_cn: "资生堂", name_en: "Shiseido" },
  ],
  cities: [{ key: "guangzhou", label: "Quảng Châu" }, { key: "shenzhen", label: "Thâm Quyến" }],
  query_packs: [
    { key: "guangzhou", label: "Kết hợp Quảng Châu", priority: 1, default: true, caution: null, cities: ["guangzhou"], region_codes: ["4401"], queries: ["广州 欧美大牌护肤品 批发 公司", "广州 国际一线美妆品牌 供应链"] },
    { key: "intl_premium", label: "Mỹ phẩm Âu Mỹ cao cấp, thương hiệu quốc tế", priority: 2, default: true, caution: null, cities: [], region_codes: [], queries: ["欧美大牌护肤品批发", "国际一线护肤品牌批发"] },
    { key: "duty_free_parallel", label: "Miễn thuế, nhập khẩu song song, xuyên biên giới (mở rộng)", priority: 8, default: false,
      caution: "Tìm kiếm mở rộng: kiểm tra kỹ nguồn gốc, hạn dùng, điều kiện lưu thông và tình trạng hàng.", cities: [], region_codes: [], queries: ["免税美妆供应链"] },
    { key: "hangzhou", label: "Kết hợp Hàng Châu", priority: 1, default: true, caution: null, cities: ["hangzhou"], region_codes: [], queries: ["杭州 欧美大牌护肤品批发"] },
  ],
  supplier_types: [
    { key: "wholesaler", label: "Nhà bán sỉ" }, { key: "distributor", label: "Nhà phân phối" },
    { key: "trading", label: "Công ty thương mại" }, { key: "supply_chain", label: "Chuỗi cung ứng" },
  ],
  sources: [
    { key: "baidu", label: "Baidu", enabled: true, requires_account: false },
    { key: "bing_cn", label: "Bing CN", enabled: true, requires_account: false },
    { key: "baidu_b2b", label: "爱采购 (b2b.baidu)", enabled: true, requires_account: false },
    { key: "amap", label: "Amap (bản đồ)", enabled: false, requires_account: false },
    { key: "alibaba1688", label: "1688", enabled: true, requires_account: true },
  ],
  labels: {
    run_status: {
      draft: "Nháp", queued: "Đang chờ", running: "Đang chạy", partial: "Có kết quả tạm", completed: "Hoàn thành",
      completed_with_pending: "Hoàn thành (còn việc chờ)", failed: "Thất bại", cancelled: "Đã hủy",
    },
    query_status: {
      pending: "Chờ chạy", scheduled: "Đã lên lịch", running: "Đang chạy", ok: "Thành công", error: "Lỗi",
      blocked: "Bị chặn", waiting_human: "Chờ người", skipped: "Bỏ qua",
    },
    reason_code: {
      HTTP_4XX: "Lỗi HTTP 4xx", HTTP_5XX: "Lỗi máy chủ 5xx", TIMEOUT: "Quá thời gian", DNS: "Lỗi DNS", TLS: "Lỗi TLS",
      RATE_LIMITED: "Bị giới hạn tần suất", CAPTCHA: "Gặp CAPTCHA", LOGIN_REQUIRED: "Cần đăng nhập",
      ROBOTS_DISALLOW: "robots.txt chặn", BUDGET_EXCEEDED: "Hết ngân sách", CIRCUIT_OPEN: "Nguồn đang tạm ngắt",
      PROVIDER_ERROR: "Lỗi nhà cung cấp API", CANCELLED: "Đã hủy", HUMAN_TIMEOUT: "Hết hạn chờ người",
      AMBIGUOUS_SUBMIT: "Gửi không rõ kết quả", BLOCKED_DESTINATION: "Đích bị chặn",
    },
    verification_status: { verified: "Đã xác minh", cross_checked: "Đối chiếu chéo", unverified: "Chưa xác minh", conflict: "Mâu thuẫn" },
    supplier_type: {
      wholesaler: "Nhà bán sỉ", distributor: "Nhà phân phối", trading: "Công ty thương mại", supply_chain: "Chuỗi cung ứng", brand_owner: "Chủ thương hiệu",
      oem: "Gia công OEM", retail: "Bán lẻ", unrelated: "Không liên quan",
    },
    source_type: {
      "1688": "1688", serp_baidu: "Baidu", serp_bing: "Bing", website: "Website", directory: "Danh bạ", amap: "Amap",
      registry: "Đăng ký kinh doanh", manual_social: "Mạng xã hội (nhập tay)",
    },
    flag_level: { critical: "Nghiêm trọng", warning: "Cảnh báo", check: "Cần kiểm tra", note: "Lưu ý" },
    config_kind: {
      keywords: "Từ khóa", sources: "Nguồn dữ liệu", llm: "Mô hình LLM", classify: "Phân loại", risk: "Quy tắc rủi ro",
      scoring: "Chấm điểm", export: "Xuất file", budget: "Ngân sách", notify: "Thông báo",
    },
    snapshot_trigger: { incremental: "Cập nhật dần", recompute: "Tính lại", finalize: "Chốt kết quả" },
    export_status: { pending: "Đang tạo", ready: "Sẵn sàng", failed: "Thất bại" },
    human_task_kind: { login_1688: "Đăng nhập 1688", captcha: "Giải CAPTCHA", registry_lookup: "Tra đăng ký KD" },
    human_task_status: { open: "Đang chờ", claimed: "Đã nhận", done: "Xong", expired: "Hết hạn", cancelled: "Đã hủy" },
    profile_status: {
      draft: "Mới tạo", needs_login: "Cần đăng nhập", ready: "Sẵn sàng", busy: "Đang chạy", cooling_down: "Đang nghỉ",
      disabled: "Đã tắt", error: "Lỗi",
    },
    host_status: { online: "Trực tuyến", degraded: "Chập chờn", offline: "Mất kết nối" },
    slot_state: {
      crawling: "Đang thu thập", idle: "Rảnh", login_needed: "Chờ đăng nhập", cooling_down: "Đang nghỉ", disabled: "Đã tắt", error: "Lỗi",
    },
    score_criterion: {
      type_match: "Đúng loại hình", legal_verified: "Pháp nhân xác minh", brand_mention: "Nhắc brand mục tiêu",
      crosscheck_level: "Mức đối chiếu chéo", years_active: "Số năm hoạt động", city_match: "Đúng thành phố",
      business_model: "Mô hình kinh doanh", brand_portfolio: "Danh mục thương hiệu", b2b_channel: "Kênh khách hàng B2B",
      logistics_scale: "Kho / quy mô", import_trade: "Nhập khẩu / xuyên biên giới", track_record: "Lịch sử hoạt động",
      own_phone: "SĐT của công ty", wechat: "WeChat", contact_person: "Người liên hệ", email: "Email",
      website_or_shop: "Website / gian hàng / tài khoản", address: "Địa chỉ",
    },
    priority_group: {
      A: "A · Tiềm năng cao, đã có liên hệ", B: "B · Tiềm năng cao, cần tìm liên hệ",
      C: "C · Có liên hệ, chưa đủ dấu hiệu quy mô", D: "D · Không phù hợp / rủi ro",
    },
    follow_up: { need_contact: "Cần tìm liên hệ", need_check: "Cần xác minh", ready: "Sẵn sàng liên hệ" },
    contact_owner: { company: "Của công ty", organizer: "Có thể của ban tổ chức", platform: "Có thể của nền tảng", shared: "Dùng chung với công ty khác", listing: "Một trong nhiều số của trang danh sách" },
    contact_kind: {
      phone: "SĐT", wechat: "WeChat", email: "Email", contact_person: "Người liên hệ", website: "Website", shop: "Gian hàng 1688",
      douyin: "Douyin", xiaohongshu: "Xiaohongshu", address: "Địa chỉ",
    },
    contact_confidence: { high: "Cao", medium: "Trung bình", low: "Thấp" },
    contact_provenance: { verified: "Đã xác minh", self_declared: "Tự công bố" },
    business_tag: {
      wholesale: "Bán buôn", multi_brand: "Phân phối nhiều thương hiệu", import_trading: "Thương mại / nhập khẩu", supply_chain: "Chuỗi cung ứng",
      retail: "Bán lẻ", dropshipping: "Dropshipping", oem_odm: "OEM / ODM", ecommerce_ops: "Vận hành TMĐT", brand_owner: "Chủ thương hiệu",
    },
  },
  risk_rules: {
    no_license: { label: "Không có giấy phép", description: "Không tìm thấy mã số thuế/USCC.", level: "warning" },
    fake_brand: { label: "Nghi hàng giả", description: "Nội dung nhắc tới 'hàng A' / 'replica'.", level: "critical" },
    new_domain: { label: "Tên miền mới", description: "Website đăng ký dưới 6 tháng.", level: "note" },
  },
  currency: { usd_to_vnd: 26000 },
};

/** A slice of the administrative region catalog (GET /meta/regions). */
export const REGIONS: Record<string, RegionItem[]> = {
  provinces: [
    { code: "44", name: "广东省", name_vi: "Quảng Đông", level: 1, has_children: true },
    { code: "33", name: "浙江省", name_vi: "Chiết Giang", level: 1, has_children: true },
  ],
  "44": [
    { code: "4401", name: "广州市", name_vi: "Quảng Châu", level: 2, has_children: true },
    { code: "4403", name: "深圳市", name_vi: "Thâm Quyến", level: 2, has_children: true },
    { code: "4419", name: "东莞市", name_vi: "Đông Quản", level: 2, has_children: false },
  ],
  "4401": [
    { code: "440106", name: "天河区", name_vi: null, level: 3, has_children: false },
    { code: "440111", name: "白云区", name_vi: null, level: 3, has_children: false },
  ],
};
