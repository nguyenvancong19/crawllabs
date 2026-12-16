/**
 * The customer's list of known suppliers (CSV or XLSX). Columns are recognised by their header in
 * Vietnamese, Chinese or English; every non-empty cell of a known column becomes one item.
 */
import { referenceValue, type ReferenceKind } from "@sourcinghub/core";
import ExcelJS from "exceljs";

import { inputKey, xlsxForExcelJs } from "./run-input.ts";

export const MAX_REFERENCE_ROWS = 20_000;

const HEADERS: Readonly<Record<ReferenceKind, readonly string[]>> = {
  name: ["ten", "tencongty", "tennhacungcap", "tenphaply", "tendoanhnghiep", "congty", "company", "companyname", "name", "suppliername", "公司名称", "企业名称", "公司", "名称"],
  shop: ["shop", "shopid", "cuahang", "machuahang", "1688", "店铺", "店铺id"],
  domain: ["website", "web", "trangweb", "domain", "tenmien", "url", "网站", "官网"],
  phone: ["sdt", "SĐT (của công ty)", "sodienthoai", "dienthoai", "phone", "tel", "telephone", "mobile", "电话", "手机", "联系电话"],
  wechat: ["wechat", "weixin", "wechatid", "微信", "微信号"],
  uscc: ["uscc", "mst", "masothue", "masodoanhnghiep", "taxid", "creditcode", "统一社会信用代码", "信用代码", "税号"],
};

export interface ReferenceInputItem {
  readonly kind: ReferenceKind;
  readonly rawValue: string;
  readonly normValue: string;
}

export interface ReferenceInput {
  readonly items: readonly ReferenceInputItem[];
  readonly skippedRows: readonly { readonly row: number; readonly reason: string }[];
}

/** The column of the batch file ("Đã biết / Chưa biết"): when present, only rows marked known are read. */
const KNOWN_HEADERS = ["dabietchuabiet", "dabiet", "known", "已知"];
const KNOWN_YES = /^(?:đã biết|da biet|biết|đã liên hệ|có|co|x|yes|y|1|known|已知|是)$/iu;
/** One cell may hold several values (SĐT: "+8620…; +86138…"). */
const VALUE_SEPARATOR = /[;；\n]/u;
/** Our own exports prefix "'" to text that looks like a formula (+86…); it is not part of the value. */
const FORMULA_GUARD = /^'(?=[=+\-@|])/u;

function kindOfHeader(header: string): ReferenceKind | null {
  const key = inputKey(header);
  const found = (Object.entries(HEADERS) as [ReferenceKind, readonly string[]][]).find(([, names]) => names.some((name) => inputKey(name) === key));
  return found?.[0] ?? null;
}

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF); a UTF-8 BOM is ignored. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/u, "");
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  if (cell || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}

async function xlsxRows(bytes: Buffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsxForExcelJs(bytes) as never);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("File Excel không có sheet nào.");
  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      if (cell.type === ExcelJS.ValueType.Formula) throw new Error(`Dòng ${row.number}: không dùng công thức, chỉ nhập giá trị.`);
      cells[column - 1] = cell.text;
    });
    rows.push(Array.from(cells, (value) => value ?? ""));
  });
  return rows;
}

export async function readReferenceInput(bytes: Buffer, filename: string): Promise<ReferenceInput> {
  const rows = /\.xlsx$/i.test(filename) ? await xlsxRows(bytes) : parseCsv(bytes.toString("utf8"));
  const [header = [], ...body] = rows;
  const columns = header.map(kindOfHeader);
  const knownColumn = header.findIndex((h) => KNOWN_HEADERS.includes(inputKey(h)));
  if (!columns.some(Boolean)) {
    throw new Error("Không nhận ra cột nào. Dòng đầu cần có ít nhất một cột: Tên công ty, Shop 1688, Website, SĐT, WeChat hoặc Mã số doanh nghiệp (USCC).");
  }
  if (body.length > MAX_REFERENCE_ROWS) throw new Error(`Tối đa ${MAX_REFERENCE_ROWS.toLocaleString("vi-VN")} dòng mỗi danh sách.`);
  const items: ReferenceInputItem[] = [];
  const skippedRows: { row: number; reason: string }[] = [];
  body.forEach((cells, index) => {
    const row = index + 2;
    if (knownColumn >= 0 && !KNOWN_YES.test(cells[knownColumn]?.trim() ?? "")) return;
    let found = 0;
    const invalid: string[] = [];
    columns.forEach((kind, column) => {
      if (!kind) return;
      for (const raw of (cells[column] ?? "").split(VALUE_SEPARATOR).map((v) => v.trim().replace(FORMULA_GUARD, "")).filter(Boolean)) {
        const norm = referenceValue(kind, raw);
        if (norm) { items.push({ kind, rawValue: raw, normValue: norm }); found++; }
        else invalid.push(header[column] ?? kind);
      }
    });
    if (found === 0 && cells.some((cell) => cell.trim())) skippedRows.push({ row, reason: invalid.length ? `Giá trị không hợp lệ: ${invalid.join(", ")}` : "Không có giá trị ở cột được nhận" });
  });
  return { items, skippedRows };
}
