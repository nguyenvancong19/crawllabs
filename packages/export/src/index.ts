import type { LinkOptions } from "./links.ts";
import type { ExportConfig, ExportData } from "./model.ts";
import { renderCsvZip, renderXlsx } from "./render.ts";
import { buildSheets } from "./sheets.ts";

export * from "./batch-sheets.ts";
export * from "./consolidate.ts";
export * from "./funnel.ts";
export * from "./links.ts";
export * from "./reference-input.ts";
export * from "./run-input.ts";
export * from "./model.ts";
export * from "./render.ts";
export * from "./sheets.ts";

export const EXPORT_CONTENT_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "application/zip",
} as const;

/** Builds the export file of a snapshot in the requested format. */
export async function buildExport(data: ExportData, config: ExportConfig, links: LinkOptions, format: "xlsx" | "csv"): Promise<Buffer> {
  const sheets = buildSheets(data, config, links);
  const options = { font: config.format.cjk_font, escapeFormulas: config.format.escape_formulas };
  return format === "xlsx" ? renderXlsx(sheets, options) : renderCsvZip(sheets, options);
}
