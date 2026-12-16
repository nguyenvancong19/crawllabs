/**
 * The customer file of a batch: "Nguồn tìm được tại <city>" lists each supplier once across all
 * brand runs, with two columns the customer fills in (Đã biết / Chưa biết, Ghi chú). Uploading
 * the filled file as a reference list (rows marked "Đã biết") makes "Mới" meaningful next time.
 */
import { targetLabel, type KeywordsConfig } from "@sourcinghub/core";

import { consolidate, type BatchRun, type ConsolidatedSupplier } from "./consolidate.ts";
import { renderXlsx, type RenderOptions } from "./render.ts";
import { FOLLOW_UP_LABELS, GROUP_LABELS, TYPE_LABELS, type Cell, type SheetModel, type TableModel, type Tone } from "./sheets.ts";
import type { ColumnSpec } from "./model.ts";

export interface BatchExportData {
  readonly name: string;
  readonly city: string;
  readonly createdAt: Date;
  readonly runs: readonly BatchRun[];
  /** Brand key → Chinese name (雅诗兰黛); product key (estee_lauder.anr_serum) → official name. */
  readonly brandNames: Readonly<Record<string, string>>;
  readonly productNames: Readonly<Record<string, string>>;
}

const RUN_STATUS: Readonly<Record<string, string>> = {
  draft: "Nháp", queued: "Chờ chạy", running: "Đang chạy", partial: "Đang xử lý kết quả", completed: "Hoàn thành",
  completed_with_pending: "Hoàn thành (còn nguồn chưa xong)", failed: "Lỗi", cancelled: "Đã hủy",
};
const dayText = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;

/** Header of the column the customer fills in; the reference-list upload reads it back. */
export const KNOWN_COLUMN = "Đã biết / Chưa biết";
const MAX_SOURCES = 3;

const col = (label: string, width?: number, wrap = false): ColumnSpec => ({ field: label, label, wrap, ...(width && { width }) });

const SUPPLIER_COLUMNS: readonly ColumnSpec[] = [
  col("STT", 6), col("Nhóm ưu tiên", 22, true), col("Trạng thái", 16), col("Tên nhà cung cấp", 30, true), col("Tên pháp lý", 30, true),
  col("Địa chỉ", 36, true), col("SĐT (của công ty)", 18, true), col("WeChat", 16, true), col("Website", 24, true), col("USCC", 22), col("Loại hình", 16),
  col("Brand tìm thấy", 24, true), col("Sản phẩm trọng tâm", 28, true), col("Số brand", 9), col("Điểm cao nhất", 10), col("Độ đầy đủ liên hệ", 10),
  col("Shortlist của brand", 22, true), col("Rủi ro", 14), col("Link bằng chứng", 40, true),
  col(KNOWN_COLUMN, 16), col("Ghi chú của khách", 30, true),
];

const names = (keys: readonly string[], map: Readonly<Record<string, string>>) => keys.map((k) => map[k] ?? k).join(", ");

/** "YSL Loveshine Candy Glow (5B Nude Crush, 7B Nude Pleasure)": each product with the shades/sizes seen. */
function productText(s: ConsolidatedSupplier, data: BatchExportData): string {
  return s.products.map((product) => {
    const variants = s.variants.filter((v) => v.startsWith(`${product}.`)).map((v) => data.productNames[v] ?? v.slice(product.length + 1));
    const name = data.productNames[product] ?? product;
    return variants.length ? `${name} (${variants.join(", ")})` : name;
  }).join("; ");
}

function riskText(s: ConsolidatedSupplier): string {
  return [s.critical && `${s.critical} nghiêm trọng`, s.warning && `${s.warning} cảnh báo`].filter(Boolean).join(", ");
}

function tone(s: ConsolidatedSupplier): Tone | null {
  return s.critical > 0 ? "critical" : s.warning > 0 ? "warning" : null;
}

function supplierTable(suppliers: readonly ConsolidatedSupplier[], data: BatchExportData): TableModel {
  return {
    columns: SUPPLIER_COLUMNS,
    rows: suppliers.map((s, i): Cell[] => [
      i + 1, s.priorityGroup ? GROUP_LABELS[s.priorityGroup] ?? s.priorityGroup : "", s.followUp ? FOLLOW_UP_LABELS[s.followUp] ?? s.followUp : "",
      s.name, s.legalName, s.address, s.phones.join("; "), s.wechat.join("; "), s.websites.join("; "), s.uscc,
      TYPE_LABELS[s.supplierType] ?? s.supplierType, names(s.brands, data.brandNames), productText(s, data),
      s.brands.length, Math.round(s.bestScore * 10) / 10, s.contactTotal, names(s.shortlistBrands, data.brandNames), riskText(s),
      s.sources.slice(0, MAX_SOURCES).join("\n"), null, null,
    ]),
    tones: suppliers.map(tone),
  };
}

function shortlistByBrand(suppliers: readonly ConsolidatedSupplier[], data: BatchExportData): TableModel[] {
  const brands = [...new Set(data.runs.flatMap((r) => r.brands))];
  return brands.map((brand) => {
    const rows = suppliers.filter((s) => s.shortlistBrands.includes(brand));
    return {
      title: `${data.brandNames[brand] ?? brand} — ${rows.length} nhà cung cấp`,
      columns: [col("STT", 6), col("Nhóm", 6), col("Tên nhà cung cấp", 30, true), col("Điểm cao nhất", 10), col("Loại hình", 16), col("Địa chỉ", 36, true), col("SĐT (của công ty)", 18, true), col("WeChat", 16, true)],
      rows: rows.map((s, i): Cell[] => [i + 1, s.priorityGroup ?? "", s.name, Math.round(s.bestScore * 10) / 10, TYPE_LABELS[s.supplierType] ?? s.supplierType, s.address, s.phones.join("; "), s.wechat.join("; ")]),
    };
  });
}

function summary(suppliers: readonly ConsolidatedSupplier[], data: BatchExportData): TableModel[] {
  const found = data.runs.reduce((n, r) => n + r.suppliers.length, 0);
  const inArea = suppliers.filter((s) => s.regionStatus !== "outside");
  return [
    {
      title: `${data.name} — ${data.city}`,
      columns: [col("Mục", 34), col("Giá trị", 60, true)],
      rows: [
        ["Ngày tạo", dayText(data.createdAt)],
        ["Số lần chạy", data.runs.length],
        ["Nhà cung cấp tìm được (trước khi gộp)", found],
        [`Nguồn tìm được tại ${data.city} (sau khi gộp trùng)`, inArea.length],
        ["Có trong Shortlist của ít nhất một brand", inArea.filter((s) => s.shortlistBrands.length > 0).length],
        ["Ngoài khu vực", suppliers.length - inArea.length],
        ["Cách dùng", `Cột “${KNOWN_COLUMN}”: ghi “Đã biết” cho nhà cung cấp Bên A đã biết hoặc đã liên hệ. Gửi lại file đã điền cho bên thực hiện: các lần chạy sau sẽ đánh dấu “Mới” cho nhà cung cấp chưa biết.`],
        ["Gộp trùng", "Một dòng cho mỗi nhà cung cấp: cùng mã USCC, cùng SĐT, cùng tên pháp lý hoặc cùng khóa nhận diện ở các lần chạy khác nhau. Hai mã USCC khác nhau không bao giờ bị gộp."],
      ],
    },
    {
      title: "Các lần chạy",
      columns: [col("Lần chạy", 40, true), col("Brand", 20), col("Sản phẩm", 24, true), col("Trạng thái", 14), col("Snapshot", 10), col("Nhà cung cấp", 12), col("Shortlist", 10)],
      rows: data.runs.map((r): Cell[] => [
        r.label, names(r.brands, data.brandNames), r.product, RUN_STATUS[r.status] ?? r.status, r.snapshotSeq, r.suppliers.length, r.suppliers.filter((s) => s.inShortlist).length,
      ]),
    },
  ];
}

/** A batch as read from the database (db `loadBatchExport`). */
export interface LoadedBatch {
  readonly name: string;
  readonly createdAt: Date;
  readonly runs: readonly (Omit<BatchRun, "label" | "brands"> & { readonly brandKeys: readonly string[]; readonly cityKey: string })[];
}

/** Display names from the keywords config: 雅诗兰黛, 雅诗兰黛特润修护肌活精华露, "Estée Lauder · 小棕瓶 · #12". */
export function batchExportData(batch: LoadedBatch, keywords: KeywordsConfig): BatchExportData {
  const brands = Object.entries(keywords.brands);
  const label = (run: LoadedBatch["runs"][number]) =>
    [run.brandKeys.map((k) => keywords.brands[k]?.name_en ?? k).join(", "), run.product, `#${run.id}`].filter(Boolean).join(" · ");
  return {
    name: batch.name,
    createdAt: batch.createdAt,
    city: [...new Set(batch.runs.map((run) => targetLabel(keywords, run.cityKey)))].join(", "),
    runs: batch.runs.map((run) => ({ ...run, label: label(run), brands: run.brandKeys })),
    brandNames: Object.fromEntries(brands.map(([key, b]) => [key, b.name_cn])),
    productNames: Object.fromEntries(brands.flatMap(([key, b]) => Object.entries(b.products).flatMap(([p, product]) => [
      [`${key}.${p}`, product.official_name],
      ...Object.entries(product.variants).map(([code, label]) => [`${key}.${p}.${code}`, label === code ? code : `${code} ${label}`]),
    ]))),
  };
}

export function buildBatchSheets(data: BatchExportData): SheetModel[] {
  const suppliers = consolidate(data.runs);
  const inArea = suppliers.filter((s) => s.regionStatus !== "outside");
  return [
    { key: "found", label: `Nguồn tìm được tại ${data.city}`, tables: [supplierTable(inArea, data)] },
    { key: "shortlist_by_brand", label: "Shortlist theo brand", tables: shortlistByBrand(inArea, data) },
    { key: "outside", label: "Ngoài khu vực", tables: [supplierTable(suppliers.filter((s) => s.regionStatus === "outside"), data)] },
    { key: "summary", label: "Thống kê", tables: summary(suppliers, data) },
  ];
}

export async function buildBatchExport(data: BatchExportData, options: RenderOptions): Promise<Buffer> {
  return renderXlsx(buildBatchSheets(data), options);
}
