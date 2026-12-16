import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { buildBatchExport, buildBatchSheets, consolidate, KNOWN_COLUMN, readReferenceInput, type BatchExportData, type BatchRun, type ExportSupplier } from "../src/index.ts";

const USCC = "91440101MA59TNF34Q";
const OTHER_USCC = "91440300MA5DC6QX9C";

function supplier(id: number, canonical: Record<string, unknown>, extra: Partial<ExportSupplier> = {}): ExportSupplier {
  return {
    supplierId: id, supplierKey: `site:s${id}.cn`, rank: null, inShortlist: false, regionStatus: "match", isNew: false,
    supplierType: "wholesaler", typeReason: "", canonical, verification: {}, flags: [], scoreTotal: 40, breakdown: {},
    sources: [{ url: `https://s${id}.cn/`, evidenceId: id }], ...extra,
  };
}

const run = (id: number, brands: string[], suppliers: ExportSupplier[], product: string | null = null): BatchRun =>
  ({ id, label: `run ${id}`, status: "completed", brands, product, snapshotSeq: 1, suppliers });

describe("one row per supplier across the batch", () => {
  it("merges a supplier found for two brands by USCC, phone or legal name", () => {
    const rows = consolidate([
      run(1, ["lancome"], [
        supplier(1, { name: "广州美妆贸易有限公司", uscc: USCC, brands: ["lancome"] }, { inShortlist: true, scoreTotal: 70 }),
        supplier(2, { name: "白云美妆商行", phone: ["+862088887777"] }),
        supplier(3, { legal_name: "广州花城化妆品有限公司" }),
      ]),
      run(2, ["ysl"], [
        supplier(11, { name: "美妆贸易", uscc: USCC, brands: ["ysl"], products: ["ysl.lip"] }, { scoreTotal: 50 }),
        supplier(12, { name: "白云美妆", phone: ["+862088887777"] }),
        supplier(13, { legal_name: "广州花城化妆品有限公司" }),
      ]),
    ]);

    expect(rows).toHaveLength(3);
    const [first] = rows;
    expect(first).toMatchObject({ name: "广州美妆贸易有限公司", uscc: USCC, bestScore: 70, shortlistBrands: ["lancome"], products: ["ysl.lip"] });
    expect([...first!.brands].sort()).toEqual(["lancome", "ysl"]);
    expect(rows.every((r) => r.members.length === 2)).toBe(true);
  });

  it("keeps the best group across runs and lists only the company's own phones", () => {
    const contact = (value: string, owner: string) => ({ kind: "phone", value, owner, provenance: "self_declared", confidence: "medium", sources: [] });
    const [row] = consolidate([
      run(1, ["lancome"], [supplier(1, { name: "广州美妆贸易有限公司", uscc: USCC }, {
        priorityGroup: "B", followUp: "need_contact", contactTotal: 0, contacts: [contact("+862011112222", "organizer")],
      })]),
      run(2, ["ysl"], [supplier(11, { name: "广州美妆贸易有限公司", uscc: USCC }, {
        priorityGroup: "A", followUp: "ready", contactTotal: 30, contacts: [contact("+862088887777", "company")],
      })]),
    ]);

    expect(row).toMatchObject({ priorityGroup: "A", followUp: "ready", contactTotal: 30, phones: ["+862088887777"] });
  });

  it("never merges two different USCCs, nor suppliers sharing a 400 service number", () => {
    const rows = consolidate([
      run(1, ["dior"], [supplier(1, { uscc: USCC, phone: ["+862011112222"] }), supplier(2, { phone: ["+864008200015"] })]),
      run(2, ["mac"], [supplier(11, { uscc: OTHER_USCC, phone: ["+862011112222"] }), supplier(12, { phone: ["+864008200015"] })]),
    ]);
    expect(rows).toHaveLength(4);
  });

  it("keeps a supplier inside the area when any run places it there", () => {
    const rows = consolidate([
      run(1, ["dior"], [supplier(1, { uscc: USCC }, { regionStatus: "unknown" })]),
      run(2, ["mac"], [supplier(11, { uscc: USCC }, { regionStatus: "match" })]),
      run(3, ["nars"], [supplier(21, { uscc: OTHER_USCC }, { regionStatus: "outside" })]),
    ]);
    expect(rows.map((r) => r.regionStatus).sort()).toEqual(["match", "outside"]);
  });
});

describe("the customer file", () => {
  const data: BatchExportData = {
    name: "20 thương hiệu",
    city: "Quảng Châu",
    createdAt: new Date("2026-10-21T00:00:00Z"),
    runs: [
      run(1, ["lancome"], [supplier(1, { name: "广州美妆贸易有限公司", uscc: USCC, phone: ["+862088887777", "+8613800138000"], website: ["mz.cn"] }, { inShortlist: true, scoreTotal: 70 })]),
      run(2, ["ysl"], [
        supplier(11, { name: "美妆贸易", uscc: USCC, products: ["ysl.lip", "ysl.candy_glow"], product_variants: ["ysl.candy_glow.5B"] }),
        supplier(12, { name: "深圳某某", uscc: OTHER_USCC }, { regionStatus: "outside" }),
      ], "YSL口红"),
    ],
    brandNames: { lancome: "兰蔻", ysl: "圣罗兰" },
    productNames: { "ysl.lip": "YSL唇部", "ysl.candy_glow": "YSL Loveshine Candy Glow", "ysl.candy_glow.5B": "5B Nude Crush" },
  };

  it("lists the found suppliers once, the customer columns empty, outside ones apart", () => {
    const sheets = buildBatchSheets(data);
    expect(sheets.map((s) => s.label)).toEqual(["Nguồn tìm được tại Quảng Châu", "Shortlist theo brand", "Ngoài khu vực", "Thống kê"]);
    const found = sheets[0]!.tables[0]!;
    expect(found.columns.map((c) => c.label)).toContain(KNOWN_COLUMN);
    expect(found.rows).toHaveLength(1);
    const row = Object.fromEntries(found.columns.map((c, i) => [c.label, found.rows[0]![i]]));
    expect(row).toMatchObject({ "Brand tìm thấy": "兰蔻, 圣罗兰", "Sản phẩm trọng tâm": "YSL唇部; YSL Loveshine Candy Glow (5B Nude Crush)", "Số brand": 2, "Shortlist của brand": "兰蔻", [KNOWN_COLUMN]: null });
    expect(sheets[2]!.tables[0]!.rows).toHaveLength(1);
    expect(sheets[1]!.tables.map((t) => t.title)).toEqual(["兰蔻 — 1 nhà cung cấp", "圣罗兰 — 0 nhà cung cấp"]);
  });

  it("reads back only the rows the customer marked known", async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await buildBatchExport(data, { font: "Microsoft YaHei", escapeFormulas: true })) as never);
    const sheet = workbook.getWorksheet("Nguồn tìm được tại Quảng Châu")!;
    const header = (sheet.getRow(1).values as unknown[]).map(String);
    sheet.getRow(2).getCell(header.indexOf(KNOWN_COLUMN)).value = "Đã biết";
    sheet.addRow(header.slice(1).map((h) => (h === "Tên nhà cung cấp" ? "不认识的公司" : h === KNOWN_COLUMN ? "Chưa biết" : null)));
    const filled = Buffer.from(await workbook.xlsx.writeBuffer());

    const input = await readReferenceInput(filled, "filled.xlsx");
    const values = input.items.map((i) => `${i.kind}:${i.rawValue}`);
    expect(values).toEqual(expect.arrayContaining(["name:广州美妆贸易有限公司", "phone:+862088887777", "phone:+8613800138000", `uscc:${USCC}`, "domain:mz.cn"]));
    expect(values.some((v) => v.includes("不认识"))).toBe(false);
  });
});
