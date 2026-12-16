/**
 * Sheet models → XLSX (exceljs) or CSV zip (one UTF-8-with-BOM file per sheet). Header rows frozen
 * and filtered, flag colours, CJK font, wrap/width from config, and spreadsheet formula injection
 * neutralised (`= + - @ \t \r` prefixed with an apostrophe, plain numbers such as phones kept).
 */
import ExcelJS from "exceljs";
import { strToU8, zipSync } from "fflate";

import type { Cell, Link, SheetModel, TableModel, Tone } from "./sheets.ts";

export interface RenderOptions {
  readonly font: string;
  readonly escapeFormulas: boolean;
}

const FILLS: Readonly<Record<Tone, string>> = { critical: "FFFFC7CE", warning: "FFFFE0B2", note: "FFFFF9C4", new: "FFDCEFD9" };
const PLAIN_NUMBER = /^[+-]?\d[\d ]*$/;
const CONTROL_START = /^[\t\r\n]/;
const FORMULA_START = /^[=+\-@|]/;
/** Whitespace and invisible characters some importers strip before reading a cell. */
const LEADING_BLANK = new RegExp("^[\\s\\u00a0\\u200b-\\u200f\\u2028\\u2029\\u3000\\ufeff]+", "u");
/** Excel rejects longer cell text (32,767); keep a margin. */
export const MAX_CELL_CHARS = 32_000;

/** Prefixes an apostrophe when a spreadsheet could read the text as a formula (also after blanks or full-width ＝＋－＠). */
export function escapeFormula(text: string): string {
  if (CONTROL_START.test(text)) return `'${text}`;
  const visible = text.replace(LEADING_BLANK, "").normalize("NFKC");
  return FORMULA_START.test(visible) && !PLAIN_NUMBER.test(visible) ? `'${text}` : text;
}

const clip = (text: string) => (text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text);
const safeText = (text: string, options: RenderOptions) => clip(options.escapeFormulas ? escapeFormula(text) : text);

/** Sheet names: max 31 characters, none of \\ / ? * [ ] : (Excel and exceljs reject them). */
export function sheetName(label: string): string {
  return label.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31) || "Sheet";
}

const isLink = (cell: Cell): cell is Link => typeof cell === "object" && cell !== null && "url" in cell;

function cellText(cell: Cell): string {
  if (cell === null) return "";
  if (isLink(cell)) return cell.text;
  if (cell instanceof Date) return cell.toISOString();
  return String(cell);
}

function writeTable(sheet: ExcelJS.Worksheet, table: TableModel, options: RenderOptions, first: boolean): void {
  if (!first) sheet.addRow([]);
  if (table.title) sheet.addRow([safeText(table.title, options)]).font = { name: options.font, bold: true, size: 12 };
  const header = sheet.addRow(table.columns.map((c) => safeText(c.label, options)));
  header.font = { name: options.font, bold: true };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF4" } };
  const headerRow = header.number;
  table.rows.forEach((cells, i) => {
    const row = sheet.addRow(
      cells.map((cell) => {
        if (isLink(cell)) return { text: safeText(cell.text, options), hyperlink: cell.url };
        if (typeof cell === "string") return safeText(cell, options);
        return cell;
      }),
    );
    row.font = { name: options.font };
    row.alignment = { vertical: "top" };
    const tone = table.tones?.[i];
    if (tone) row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: FILLS[tone] } };
    cells.forEach((cell, c) => {
      if (isLink(cell)) row.getCell(c + 1).font = { name: options.font, color: { argb: "FF1F5FBF" }, underline: true };
      if (table.columns[c]?.wrap) row.getCell(c + 1).alignment = { vertical: "top", wrapText: true };
    });
  });
  table.columns.forEach((c, i) => {
    const column = sheet.getColumn(i + 1);
    column.width = Math.max(column.width ?? 0, c.width ?? Math.min(40, Math.max(10, c.label.length + 2)));
  });
  if (first && table.rows.length > 0) {
    sheet.views = [{ state: "frozen", ySplit: headerRow }];
    sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: table.columns.length } };
  }
}

export async function renderXlsx(sheets: readonly SheetModel[], options: RenderOptions): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "AI Supplier Sourcing";
  const used = new Set<string>();
  for (const model of sheets) {
    // Excel compares sheet names case-insensitively and rejects duplicates.
    let name = sheetName(model.label);
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${sheetName(model.label).slice(0, 27)} (${n})`;
    used.add(name.toLowerCase());
    const sheet = workbook.addWorksheet(name);
    model.tables.forEach((table, i) => writeTable(sheet, table, options, i === 0));
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function csvField(text: string): string {
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function tableCsv(table: TableModel, options: RenderOptions): string[] {
  const value = (cell: Cell) => {
    const text = isLink(cell) ? `${cell.text} (${cell.url})` : cellText(cell);
    return csvField(safeText(text, options));
  };
  return [
    ...(table.title ? [csvField(safeText(table.title, options))] : []),
    table.columns.map((c) => csvField(safeText(c.label, options))).join(","),
    ...table.rows.map((row) => row.map(value).join(",")),
  ];
}

/** One `<sheet>.csv` per sheet in a zip; tables of a sheet are separated by a blank line. */
export function renderCsvZip(sheets: readonly SheetModel[], options: RenderOptions): Buffer {
  const files: Record<string, Uint8Array> = {};
  sheets.forEach((model, i) => {
    const lines = model.tables.flatMap((table, t) => [...(t > 0 ? [""] : []), ...tableCsv(table, options)]);
    files[`${String(i + 1).padStart(2, "0")}-${model.key}.csv`] = strToU8(`\uFEFF${lines.join("\r\n")}\r\n`);
  });
  return Buffer.from(zipSync(files));
}
