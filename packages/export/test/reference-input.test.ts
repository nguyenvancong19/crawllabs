import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { parseCsv, readReferenceInput } from "../src/reference-input.ts";

describe("customer reference list", () => {
  it("reads a CSV with Vietnamese headers and normalises each kind", async () => {
    const csv = "﻿Tên công ty,SĐT,Website,Mã số thuế,WeChat\n"
      + '"广州某某贸易有限公司",020-8765 4321,https://www.gz-meizhuang.cn/about,91440101MA59TNF34Q,GZ_Beauty\n'
      + ",,,,\n"
      + "某某商行,không có,,123,\n";

    const input = await readReferenceInput(Buffer.from(csv), "list.csv");

    expect(input.items).toEqual(expect.arrayContaining([
      { kind: "name", rawValue: "广州某某贸易有限公司", normValue: "广州某某贸易有限公司" },
      { kind: "phone", rawValue: "020-8765 4321", normValue: "+862087654321" },
      { kind: "domain", rawValue: "https://www.gz-meizhuang.cn/about", normValue: "gz-meizhuang.cn" },
      { kind: "uscc", rawValue: "91440101MA59TNF34Q", normValue: "91440101MA59TNF34Q" },
      { kind: "wechat", rawValue: "GZ_Beauty", normValue: "gz_beauty" },
      { kind: "name", rawValue: "某某商行", normValue: "某某商行" },
    ]));
    expect(input.items).toHaveLength(6);
    expect(input.skippedRows).toEqual([]);
  });

  it("reports rows with no usable value and refuses files without known columns", async () => {
    const input = await readReferenceInput(Buffer.from("SĐT\nabc\n"), "list.csv");
    expect(input.skippedRows).toEqual([{ row: 2, reason: "Giá trị không hợp lệ: SĐT" }]);
    await expect(readReferenceInput(Buffer.from("Ghi chú\nx\n"), "x.csv")).rejects.toThrow(/Không nhận ra cột/);
  });

  it("reads the first sheet of an XLSX with Chinese headers", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("名单");
    sheet.addRow(["公司名称", "电话"]);
    sheet.addRow(["合肥御茵贸易有限公司", "13800138000"]);
    const input = await readReferenceInput(Buffer.from(await workbook.xlsx.writeBuffer()), "名单.xlsx");

    expect(input.items.map((i) => [i.kind, i.normValue])).toEqual([["name", "合肥御茵贸易有限公司"], ["phone", "+8613800138000"]]);
  });

  it("parses quoted CSV fields", () => {
    expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3')).toEqual([["a", "b, c", 'd "e"'], ["1", "2", "3"]]);
  });
});
