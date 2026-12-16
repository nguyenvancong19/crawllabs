/** Application XLSX input reader. Formulas are rejected rather than using stale cached values. */
import ExcelJS from "exceljs";
import { Unzip, UnzipInflate, zipSync, strFromU8, strToU8 } from "fflate";

export interface ExcelInputRow { row_number: number; brand: string; product: string; city: string; supplier_types: string; sources: string }
export const inputKey = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const HEADERS: Record<Exclude<keyof ExcelInputRow, "row_number">, string[]> = {
  brand: ["brand", "thuonghieu"], product: ["tensanpham", "sanpham", "product", "productname"],
  city: ["thanhpho", "khuvuc", "city", "citykey"],
  supplier_types: ["loaihinhcungcap", "loaihinh", "suppliertypes", "suppliertype"],
  sources: ["nguon", "nguontimkiem", "sources"],
};
const MAX_FILE_BYTES = 500_000;
const MAX_UNZIPPED_BYTES = 8 * 1024 * 1024;

/** Inflates the workbook counting the bytes really produced: ZIP headers can lie about sizes. */
export function boundedUnzip(bytes: Uint8Array, limit = MAX_UNZIPPED_BYTES): Record<string, Uint8Array> {
  const parts: Record<string, Uint8Array[]> = {};
  let total = 0;
  const unzip = new Unzip((file) => {
    const chunks: Uint8Array[] = [];
    parts[file.name] = chunks;
    file.ondata = (error, chunk) => {
      if (error) throw error;
      total += chunk.length;
      if (total > limit) throw new Error("Nội dung Excel giải nén vượt 8 MB. Hãy bỏ các sheet/định dạng dư.");
      chunks.push(chunk);
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.push(bytes, true);
  return Object.fromEntries(Object.entries(parts).map(([name, chunks]) => [name, Buffer.concat(chunks)]));
}

/** A workbook ExcelJS can read, rebuilt from already size-checked entries (never the raw upload). */
export function xlsxForExcelJs(bytes: Uint8Array): Buffer {
  const entries = boundedUnzip(bytes);
  for (const [name, data] of Object.entries(entries)) {
    // ExcelJS hard-codes metadata prefixes (e.g. cp:lastModifiedBy) and rejects otherwise valid
    // default or renamed namespaces. Document properties are not used to import the five data
    // columns; omit them before parsing. Workbook properties, styles and cell data stay intact.
    if (/^\/?docProps\/(?:core|app|custom)\.xml$/i.test(name)) {
      delete entries[name];
      continue;
    }
    if (!name.endsWith(".xml")) continue;
    // Some exporters also prefix SpreadsheetML cell/workbook tags, which ExcelJS cannot read.
    let text = strFromU8(data);
    const prefixes = [...text.matchAll(/xmlns:([A-Za-z_][\w.-]*)="http:\/\/schemas.openxmlformats.org\/spreadsheetml\/2006\/main"/g)].map(match => match[1]!);
    for (const prefix of prefixes) {
      const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(`xmlns:${prefix}="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`, 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"').replace(new RegExp(`<(/?)${escaped}:`, "g"), "<$1");
    }
    if (prefixes.length) entries[name] = strToU8(text);
  }
  return Buffer.from(zipSync(entries));
}
export async function readExcelRunInput(bytes: Buffer): Promise<ExcelInputRow[]> {
  if (bytes.length > MAX_FILE_BYTES) throw new Error("File tối đa 500 KB và 200 bộ dữ liệu.");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsxForExcelJs(bytes) as never);
  const sheet = workbook.getWorksheet("Data") ?? workbook.worksheets[0];
  if (!sheet) throw new Error("Excel không có sheet dữ liệu.");
  if (sheet.rowCount > 10000 || sheet.columnCount > 50) throw new Error("Sheet có quá nhiều dòng/cột. Chỉ giữ bảng dữ liệu cần nhập.");
  const columns = new Map<Exclude<keyof ExcelInputRow, "row_number">, number>();
  sheet.getRow(1).eachCell((cell, index) => {
    const field = Object.entries(HEADERS).find(([, names]) => names.includes(inputKey(cell.text)))?.[0] as Exclude<keyof ExcelInputRow, "row_number"> | undefined;
    if (field) {
      if (columns.has(field)) throw new Error(`Cột bị lặp: ${field}`);
      columns.set(field, index);
    }
  });
  for (const field of Object.keys(HEADERS)) if (!columns.has(field as Exclude<keyof ExcelInputRow, "row_number">)) throw new Error(`Thiếu cột ${field}. Dòng đầu cần có Brand, Tên sản phẩm, Thành phố, Loại hình cung cấp, Nguồn.`);
  const rows: ExcelInputRow[] = [];
  sheet.eachRow((row, row_number) => {
    if (row_number === 1) return;
    const value = { row_number } as ExcelInputRow;
    for (const [field, column] of columns) {
      const cell = row.getCell(column);
      if (cell.type === ExcelJS.ValueType.Formula || cell.type === ExcelJS.ValueType.Error) throw new Error(`Dòng ${row_number}, cột ${field}: chỉ nhận giá trị nhập trực tiếp, không dùng công thức/lỗi Excel.`);
      value[field] = cell.text.trim();
    }
    if (Object.entries(value).every(([key, text]) => key === "row_number" || !text)) return;
    rows.push(value);
    if (rows.length > 200) throw new Error("Mỗi file tối đa 200 bộ dữ liệu.");
  });
  if (!rows.length) throw new Error("File không có bộ dữ liệu nào.");
  return rows;
}
