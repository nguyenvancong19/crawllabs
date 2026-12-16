import ExcelJS from "exceljs";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
  buildExport,
  buildSheets,
  escapeFormula,
  evidenceLink,
  exportConfigSchema,
  MAX_CELL_CHARS,
  renderXlsx,
  sheetName,
  signEvidenceToken,
  verifyEvidenceToken,
  type ExportData,
  type LinkOptions,
} from "../src/index.ts";

const at = new Date("2026-10-01T08:00:00Z");

const data: ExportData = {
  run: {
    id: 7,
    label: "Estée Lauder · 广州 · #7",
    status: "completed",
    brands: ["estee_lauder"],
    city: "广州",
    supplierTypes: ["wholesaler"],
    sources: ["baidu"],
    mode: "realtime",
    createdAt: at,
    startedAt: at,
    finishedAt: at,
    keywordSetSha256: "a".repeat(64),
    snapshotSeq: 3,
    snapshotCreatedAt: at,
    configVersions: [{ kind: "scoring", id: 4, sha256: "b".repeat(64) }],
    llmModels: [],
  },
  suppliers: [
    {
      supplierId: 1,
      supplierKey: "uscc:91440101MA59TNF34Q",
      rank: 1,
      inShortlist: true,
      regionStatus: "match",
      isNew: true,
      supplierType: "wholesaler",
      typeReason: "Có dấu hiệu bán sỉ",
      canonical: { name: "=HYPERLINK(\"http://evil\")", uscc: "91440101MA59TNF34Q", phone: ["+8613800138000"], brands: ["estee_lauder"] },
      verification: { uscc: "verified", phone: "unverified" },
      flags: [{ ruleId: "counterfeit_terms", level: "critical", message: "Có từ khóa hàng giả", claimId: 11, computed: null }],
      scoreTotal: 62.5,
      breakdown: { type_match: { weight: 25, s: 1, points: 25, reason: "wholesaler" }, penalty: { points: 5, warning_count: 1 } },
      sources: [{ url: "https://a.example/", evidenceId: 21 }],
    },
    {
      supplierId: 2,
      supplierKey: "site:b.example",
      rank: null,
      inShortlist: false,
      regionStatus: "outside",
      isNew: false,
      supplierType: "retail",
      typeReason: "",
      canonical: { name: "B shop" },
      verification: {},
      flags: [],
      scoreTotal: 10,
      breakdown: {},
      sources: [],
    },
  ],
  claims: [
    { supplierId: 1, claimId: 11, field: "risk_keyword", value: "高仿", quote: "高仿 1:1 原单货源", url: "https://a.example/contact", evidenceId: 22, sourceType: "website", collectedAt: at },
    { supplierId: 1, claimId: 12, field: "phone", value: "+8613800138000", quote: "手机：138 0013 8000", url: "https://a.example/contact", evidenceId: 22, sourceType: "website", collectedAt: at },
  ],
  humanTasks: [],
  queries: [
    { source: "baidu", queryText: "雅诗兰黛 批发 广州", lastRanAt: at, status: "ok", resultCount: 3, reason: null, attempts: 1 },
    { source: "alibaba1688", queryText: "雅诗兰黛 批发", lastRanAt: null, status: "skipped", resultCount: null, reason: "chưa có worker", attempts: 0 },
  ],
  suppliersBySource: { baidu: 1 },
  urls: [{ url: "https://a.example/", source: "baidu", queryText: "雅诗兰黛 批发 广州", fetchStatus: "fetched", createdSuppliers: ["=cmd"], updatedSuppliers: [] }],
  brandNames: { estee_lauder: "雅诗兰黛 / Estée Lauder" },
  riskRules: { counterfeit_terms: { level: "critical", message: "Có từ khóa hàng giả" } },
};

function config(overrides: { uscc?: boolean; shortlist?: boolean } = {}) {
  return exportConfigSchema.parse({
    supplier_columns: [
      { field: "rank", label: "Hạng" },
      { field: "name", label: "Tên supplier" },
      { field: "uscc", label: "Mã tín dụng DN", enabled: overrides.uscc ?? true },
      { field: "brands", label: "Brand" },
      { field: "phones", label: "SĐT" },
      { field: "verification", label: "Xác minh" },
      { field: "risk_flags", label: "Cờ rủi ro" },
      { field: "score_total", label: "Điểm" },
      { field: "score_explanation", label: "Giải thích điểm" },
      { field: "sources", label: "URL nguồn" },
    ],
    sheets: [
      { key: "guide", label: "Hướng dẫn" },
      { key: "shortlist", label: "Shortlist", enabled: overrides.shortlist ?? true },
      { key: "longlist", label: "Longlist" },
      { key: "outside", label: "Ngoài khu vực" },
      { key: "evidence", label: "Bằng chứng" },
      { key: "risk", label: "Rủi ro" },
      { key: "human_tasks", label: "Việc chờ người" },
      { key: "run_config", label: "Cấu hình lần chạy" },
      { key: "discovery_log", label: "Log discovery" },
    ],
  });
}

const ui: LinkOptions = { mode: "ui", publicBaseUrl: "https://sourcing.example/", exportId: 5 };

describe("escapeFormula", () => {
  it("neutralises formula starters but keeps plain numbers", () => {
    expect(escapeFormula("=1+1")).toBe("'=1+1");
    expect(escapeFormula("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(escapeFormula("-2+3")).toBe("'-2+3");
    expect(escapeFormula("\tcmd")).toBe("'\tcmd");
    expect(escapeFormula("+86 138 0013 8000")).toBe("+86 138 0013 8000");
    expect(escapeFormula("-15")).toBe("-15");
    expect(escapeFormula("广州")).toBe("广州");
  });

  it("sees formulas behind blanks, invisible characters and full-width signs", () => {
    expect(escapeFormula(" =cmd|' /C calc'!A0")).toBe("' =cmd|' /C calc'!A0");
    expect(escapeFormula("\u00a0\u200b=1+1")).toBe("'\u00a0\u200b=1+1");
    expect(escapeFormula("＝HYPERLINK(1)")).toBe("'＝HYPERLINK(1)");
    expect(escapeFormula("\nX")).toBe("'\nX");
    expect(escapeFormula("|cmd")).toBe("'|cmd");
    expect(escapeFormula("  广州")).toBe("  广州");
  });
});

describe("evidence links", () => {
  it("builds UI links", () => {
    expect(evidenceLink(21, ui)).toBe("https://sourcing.example/evidence/21?kind=shot");
  });

  it("signs links bound to evidence, export and expiry", () => {
    const expiresAt = new Date(Date.now() + 3_600_000);
    const token = signEvidenceToken("s3cret", 21, "shot", 5, expiresAt);
    expect(verifyEvidenceToken("s3cret", 21, "shot", token)).toBe(5);
    expect(verifyEvidenceToken("s3cret", 22, "shot", token)).toBeNull();
    expect(verifyEvidenceToken("s3cret", 21, "html", token)).toBeNull();
    expect(verifyEvidenceToken("other", 21, "shot", token)).toBeNull();
    expect(verifyEvidenceToken("s3cret", 21, "shot", token, new Date(expiresAt.getTime() + 2_000))).toBeNull();
    expect(verifyEvidenceToken("s3cret", 21, "shot", token.replace(/^5\./, "6."))).toBeNull();
    expect(verifyEvidenceToken("s3cret", 21, "shot", ` ${token}`)).toBeNull();
    expect(verifyEvidenceToken("s3cret", 21, "shot", "garbage")).toBeNull();

    const link = evidenceLink(21, { mode: "signed", publicBaseUrl: "https://sourcing.example", exportId: 5, secret: "s3cret", expiresAt });
    expect(link).toMatch(/^https:\/\/sourcing\.example\/api\/v1\/evidence\/21\/content\?kind=shot&token=/);
    expect(() => evidenceLink(21, { mode: "signed", publicBaseUrl: "https://x", exportId: 5 })).toThrow();
  });
});

describe("buildSheets", () => {
  it("lays out the 9 sheets with shortlist, ranking, outside-area list and the 3 discovery tables", () => {
    const sheets = buildSheets(data, config(), ui);
    expect(sheets.map((s) => s.key)).toEqual(["guide", "shortlist", "longlist", "outside", "evidence", "risk", "human_tasks", "run_config", "discovery_log"]);
    expect(sheets[3]!.tables[0]!.rows.map((r) => r[1])).toEqual(["B shop"]);
    const shortlist = sheets[1]!.tables[0]!;
    const longlist = sheets[2]!.tables[0]!;
    expect(shortlist.rows).toHaveLength(1);
    // "B shop" is proven outside the area: only in its own sheet, never also in the Longlist.
    expect(longlist.rows.map((r) => r[1])).toEqual(["=HYPERLINK(\"http://evil\")"]);
    const first = longlist.rows[0]!;
    expect(first[3]).toBe("雅诗兰黛 / Estée Lauder");
    expect(first[4]).toBe("+8613800138000");
    expect(first[5]).toBe("USCC: Đã xác minh\nSĐT: Chưa xác minh (1 nguồn)");
    expect(first[6]).toBe("[Nghiêm trọng] Có từ khóa hàng giả");
    expect(first[8]).toBe("Đúng loại 25/25: wholesaler\nTrừ 5 điểm (1 cảnh báo)");
    expect(first[9]).toEqual({ text: "https://a.example/", url: "https://sourcing.example/evidence/21?kind=shot" });
    expect(longlist.tones).toEqual(["critical"]);

    const log = sheets[8]!.tables;
    expect(log.map((t) => t.title)).toEqual(["Theo truy vấn / nguồn", "Tổng hợp theo nguồn", "URL → supplier"]);
    expect(log[1]!.rows).toEqual([
      ["baidu", "1/1", 1, 1],
      ["alibaba1688", "1/1", 0, 0],
    ]);
  });

  it("drops disabled columns and sheets (PL03 #14)", () => {
    const sheets = buildSheets(data, config({ uscc: false, shortlist: false }), ui);
    expect(sheets.map((s) => s.key)).not.toContain("shortlist");
    const longlist = sheets.find((s) => s.key === "longlist")!.tables[0]!;
    expect(longlist.columns.map((c) => c.label)).not.toContain("Mã tín dụng DN");
  });
});

describe("renderXlsx", () => {
  it("cleans sheet names, de-duplicates them and clips oversized cells", async () => {
    expect(sheetName("Log: discovery/[2026]?")).toBe("Log  discovery  2026");
    const table = { columns: [{ field: "a", label: "A", wrap: false }], rows: [["x".repeat(MAX_CELL_CHARS + 10)]] };
    const buffer = await renderXlsx(
      [
        { key: "a", label: "Data", tables: [table] },
        { key: "b", label: "data", tables: [table] },
      ],
      { font: "Arial", escapeFormulas: true },
    );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    expect(workbook.worksheets.map((s) => s.name)).toEqual(["Data", "data (2)"]);
    expect(String(workbook.worksheets[0]!.getCell("A2").value)).toHaveLength(MAX_CELL_CHARS + 1);
  });
});

describe("buildExport", () => {
  it("writes an XLSX with escaped formulas, hyperlinks and a frozen header", async () => {
    const buffer = await buildExport(data, config(), ui, "xlsx");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    expect(workbook.worksheets).toHaveLength(9);
    const longlist = workbook.getWorksheet("Longlist")!;
    expect(longlist.getCell("B2").value).toBe("'=HYPERLINK(\"http://evil\")");
    expect(longlist.getCell("B2").formula).toBeUndefined();
    expect(longlist.getCell("J2").value).toMatchObject({ hyperlink: "https://sourcing.example/evidence/21?kind=shot" });
    expect(longlist.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
  });

  it("writes a CSV zip with a BOM per sheet and escaped cells", async () => {
    const files = unzipSync(await buildExport(data, config(), ui, "csv"));
    expect(Object.keys(files)).toHaveLength(9);
    expect([...files["03-longlist.csv"]!.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const longlist = strFromU8(files["03-longlist.csv"]!);
    expect(longlist).toContain(`"'=HYPERLINK(""http://evil"")"`);
    const log = strFromU8(files["09-discovery_log.csv"]!);
    expect(log).toContain("'=cmd");
    expect(log.split("\r\n\r\n")).toHaveLength(3);
  });
});


it("exports API product price/MOQ separately and does not change SERP-only sheets", () => {
  const common = { supplierId: 1, claimId: 100, evidenceId: 100, quote: "保湿口红", url: "https://detail.1688.com/offer/123.html", sourceType: "1688", collectedAt: at };
  const extended = { ...data, claims: [...data.claims,
    { ...common, field: "1688.shop_url", value: "https://shop.1688.com/" },
    { ...common, claimId: 101, field: "price_info", value: JSON.stringify({ product_url: common.url, price: "8.50", moq: 12, currency: "CNY", unit: "支", tiers: null }) },
  ] };
  const extra = buildSheets(extended, config(), ui).find(s => s.key === "api_1688_products")!;
  expect(extra.tables[0]!.rows[0]!.slice(1,8)).toEqual(["https://shop.1688.com/", common.url, "保湿口红", "8.50", 12, "CNY", "支"]);
  expect(buildSheets(data, config(), ui).some(s => s.key === "api_1688_products")).toBe(false);
});
