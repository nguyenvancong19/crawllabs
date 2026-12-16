import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { boundedUnzip, readExcelRunInput, xlsxForExcelJs } from "../src/run-input.ts";

const template = () => readFileSync(new URL("../../../web/public/run-batch-template.xlsx", import.meta.url));
describe("Excel run input", () => {
  it.each([
    '<coreProperties xmlns="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><lastModifiedBy>User</lastModifiedBy><revision>2</revision></coreProperties>',
    '<meta:coreProperties xmlns:meta="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><meta:lastModifiedBy>User</meta:lastModifiedBy><meta:revision>2</meta:revision></meta:coreProperties>',
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><cp:lastModifiedBy>User</cp:lastModifiedBy></cp:coreProperties>',
  ])("imports cell data regardless of document-property namespace conventions", async xml => {
    const entries = unzipSync(template());
    entries["docProps/core.xml"] = strToU8(xml);
    entries["docProps/app.xml"] = strToU8('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Spreadsheet editor</Application></Properties>');
    const file = Buffer.from(zipSync(entries));
    const original = Buffer.from(file);
    const rows = await readExcelRunInput(file);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ brand: "Lancôme", product: "son môi", city: "Quảng Châu" });
    expect(file.equals(original)).toBe(true);
    const prepared = unzipSync(xlsxForExcelJs(file));
    const baseline = unzipSync(xlsxForExcelJs(template()));
    for (const name of Object.keys(entries).filter(name => name.startsWith("xl/worksheets/"))) expect(prepared[name]).toEqual(baseline[name]);
  });
  it("reads the actual downloadable template, including both sources and original row numbers", async () => {
    expect(await readExcelRunInput(template())).toEqual([
      { row_number: 2, brand: "Lancôme", product: "son môi", city: "Quảng Châu", supplier_types: "wholesaler", sources: "baidu;bing_cn" },
      { row_number: 3, brand: "L'Oréal", product: "sữa rửa mặt", city: "4401", supplier_types: "distributor;trading", sources: "baidu;bing_cn" },
    ]);
  });
  it("rejects formulas, missing columns, oversized files and more than 200 rows", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxForExcelJs(template()) as never);
    const sheet = wb.getWorksheet("Data")!;
    sheet.getCell("B2").value = { formula: '"son môi"', result: "son môi" };
    await expect(readExcelRunInput(Buffer.from(await wb.xlsx.writeBuffer()))).rejects.toThrow(/công thức/);
    sheet.getCell("B2").value = "son môi";
    sheet.getCell("A1").value = "wrong";
    await expect(readExcelRunInput(Buffer.from(await wb.xlsx.writeBuffer()))).rejects.toThrow(/Thiếu cột brand/);
    sheet.getCell("A1").value = "Brand";
    for (let i = 4; i <= 202; i++) sheet.getRow(i).values = ["brand", "product", "4401", "wholesaler", "baidu"];
    await expect(readExcelRunInput(Buffer.from(await wb.xlsx.writeBuffer()))).rejects.toThrow(/200/);
    await expect(readExcelRunInput(Buffer.alloc(500001))).rejects.toThrow(/500 KB/);
  });
});

describe("decompression bound", () => {
  const bomb = () => zipSync({ "xl/worksheets/sheet1.xml": new Uint8Array(20 * 1024 * 1024) }, { level: 9 });

  it("refuses a workbook that inflates beyond 8 MB", () => {
    expect(() => boundedUnzip(bomb())).toThrow(/vượt 8 MB/);
  });

  it("counts real output, not the sizes the ZIP headers declare", () => {
    const lying = bomb();
    const view = new DataView(lying.buffer, lying.byteOffset, lying.byteLength);
    // Local file header (PK\x03\x04): uncompressed size at +22; central directory (PK\x01\x02): at +24.
    for (let i = 0; i + 4 <= lying.length; i++) {
      const signature = view.getUint32(i, true);
      if (signature === 0x04034b50) view.setUint32(i + 22, 1_000, true);
      if (signature === 0x02014b50) view.setUint32(i + 24, 1_000, true);
    }
    expect(() => boundedUnzip(lying)).toThrow(/vượt 8 MB/);
  });

  it("keeps small workbooks intact", () => {
    const files = boundedUnzip(zipSync({ "a.xml": strToU8("<a/>") }));
    expect(strFromU8(files["a.xml"]!)).toBe("<a/>");
  });
});
