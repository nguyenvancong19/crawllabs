import { z } from "zod";
import { input, model } from "./common.ts";
import { RunCreate, Alibaba1688Api } from "./runs.ts";

export const ExcelDataRow = model("ExcelDataRow", z.object({
  row_number: z.int().min(2).max(10000),
  brand: z.string().trim().min(1).max(100),
  /** Empty: the run searches the brand itself. Several keywords or whole queries: separated by ";" or line breaks. */
  product: z.string().trim().max(1000).default(""),
  city: z.string().trim().min(1).max(100),
  supplier_types: z.string().trim().min(1).max(300),
  sources: z.string().trim().min(1).max(100),
}));
export const ExcelPreviewRequest = input("ExcelPreviewRequest", {
  filename: z.string().max(200),
  content_base64: z.string().min(1).max(700000),
});
export const ExcelPreview = model("ExcelPreview", z.object({
  rows: z.array(z.object({ row: z.object({ row_number: z.int(), brand: z.string(), product: z.string(), city: z.string(), supplier_types: z.string(), sources: z.string() }), errors: z.array(z.string()), run: RunCreate.nullable() })).max(200),
  errors: z.array(z.string()),
}));
export const ExcelBatchCreate = input("ExcelBatchCreate", {
  alibaba1688_api: Alibaba1688Api.optional(),
  name: z.string().trim().min(1).max(200),
  rows: z.array(ExcelDataRow).min(1).max(200),
  max_concurrent: z.int().min(1).max(3).default(1),
  max_queries_per_source: z.int().min(1).max(500).default(100),
  unlimited_serp_queries: z.boolean().default(true),
  baidu_depth: z.int().min(10).max(700).default(100),
  bing_depth: z.int().min(10).max(700).default(100),
  max_raw_urls: z.int().min(10).max(50000).default(1400),
  depth_per_query: z.int().min(10).max(700).default(100),
  allocation: z.enum(["per_query", "balanced"]).default("balanced"),
});
export const ExcelBatchCreated = model("ExcelBatchCreated", z.object({
  batch_id: z.uuid(), name: z.string(), run_ids: z.array(z.int().positive()),
}));
