import { randomUUID } from "node:crypto";
import { type ExcelBatchCreate, ExcelDataRow, type ExcelPreviewRequest, RunCreate } from "@sourcinghub/contracts";
import { brandNameIssue, canonicalBrandKey, regionChildren, regionNameVi, shortRegionName, sourcesConfigSchema, targetCity, type KeywordsConfig } from "@sourcinghub/core";
import { addJob, appendRunEvent, claimIdempotent, createRun, findIdempotent, loadBatchExport, loadCombinedExport, saveIdempotent, type BatchExportRows } from "@sourcinghub/db";
import { batchExportData, buildBatchExport, EXPORT_CONTENT_TYPES, inputKey, readExcelRunInput, type ExcelInputRow } from "@sourcinghub/export";
import type { FastifyReply } from "fastify";
import type { z } from "zod";
import { currentUser } from "../auth/authorize.ts";
import { sha256Hex } from "../auth/tokens.ts";
import { activeConfigBody, type AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { activeKeywords, checkRunInput } from "./runs.ts";

/** The "Tên sản phẩm" cell: one product, or several keywords / whole queries separated by ";" or lines. */
const productKeywords = (text: string) => [...new Set(text.split(/[;；\n]+/).map((s) => s.trim()).filter(Boolean))];
const tokens = (text: string) => [...new Set(text.split(/[,;|\n]+/).map(s => s.trim()).filter(Boolean))];
const TYPE_ALIASES: Record<string, string[]> = {
  wholesaler: ["nhabansi", "bansi", "banbuon"], distributor: ["nhaphanphoi", "phanphoi"],
  trading: ["congtythuongmai", "thuongmai"], supply_chain: ["chuoicungung"],
};
function cityKey(input: string, cfg: KeywordsConfig): string | null {
  if (targetCity(cfg, input)) return input;
  const key = inputKey(input);
  const configured = Object.entries(cfg.cities).filter(([id, city]) => [id, city.name_cn, city.name_vi ?? "", ...city.aliases].some(s => inputKey(s) === key));
  if (configured.length === 1) return configured[0]![0];
  const matches: string[] = [];
  const walk = (parent: string | null) => {
    for (const region of regionChildren(parent)) {
      if ([region.name, shortRegionName(region.name), regionNameVi(region.code) ?? ""].some(s => inputKey(s) === key)) matches.push(region.code);
      if (region.level < 3) walk(region.code);
    }
  };
  walk(null);
  return matches.length === 1 ? matches[0]! : null;
}

/** Same resolver is used for preview and creation. Creation never trusts the preview sent by a browser. */
export function resolveExcelRows(rows: readonly ExcelInputRow[], cfg: KeywordsConfig) {
  const seen = new Map<string, number>();
  const rowNumbers = new Set<number>();
  return rows.map(raw => {
    const errors: string[] = [];
    const parsed = ExcelDataRow.safeParse(raw);
    if (!parsed.success) errors.push(...parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`));
    if (rowNumbers.has(raw.row_number)) errors.push("Số dòng Excel bị lặp.");
    rowNumbers.add(raw.row_number);
    const brandIssue = raw.brand ? brandNameIssue(cfg, raw.brand) : null;
    if (brandIssue) errors.push(brandIssue);
    const city = cityKey(raw.city, cfg);
    if (!city) errors.push(`Khu vực "${raw.city}" chưa xác định hoặc trùng tên. Nhập mã khu vực (ví dụ 4401) hoặc tên rõ ràng.`);
    const types = tokens(raw.supplier_types).map(text => {
      const key = inputKey(text);
      const matches = Object.entries(cfg.supplier_types).filter(([id, type]) => [id, type.label, ...type.terms, ...(TYPE_ALIASES[id] ?? [])].some(s => inputKey(s) === key));
      if (matches.length !== 1) errors.push(`Loại hình "${text}" không khớp cấu hình.`);
      return matches[0]?.[0] ?? text;
    });
    const sources = tokens(raw.sources).map(text => {
      const key = inputKey(text);
      if (["baidu", "baidusearch", "baiducn"].includes(key)) return "baidu";
      if (["bing", "bingcn", "bingchina"].includes(key)) return "bing_cn";
      if (["baidub2b", "aicaigou", "爱采购", "b2bbaidu", "b2bbaiducom"].includes(key)) return "baidu_b2b";
      if (["1688", "alibaba1688"].includes(key)) return "alibaba1688";
      errors.push(`Nguồn "${text}" không hỗ trợ trong đợt Excel. Dùng baidu, bing_cn, 爱采购 (baidu_b2b) hoặc 1688.`);
      return text;
    });
    if (!sources.length) errors.push("Cần ít nhất một nguồn: baidu, bing_cn, 爱采购 hoặc 1688.");
    const run = RunCreate.safeParse({ brand_keys: [canonicalBrandKey(cfg, raw.brand)], city_key: city ?? raw.city, supplier_types: [...new Set(types)], sources: [...new Set(sources)], extra_keywords: productKeywords(raw.product), mode: "batch" });
    if (!run.success) errors.push("Thiếu hoặc sai dữ liệu bắt buộc.");
    const canonicalCity = city ? targetCity(cfg, city)?.region_code ?? city : null;
    const fingerprint = JSON.stringify([inputKey(raw.brand), inputKey(raw.product), canonicalCity, [...new Set(types)].sort(), [...new Set(sources)].sort()]);
    const duplicate = seen.get(fingerprint);
    if (duplicate) errors.push(`Trùng bộ dữ liệu với dòng ${duplicate}.`);
    else seen.set(fingerprint, raw.row_number);
    return { row: raw, errors, run: !errors.length && run.success ? run.data : null };
  });
}

export function excelBatchHandlers(ctx: AppContext): Handlers {
  /** The merged supplier file (export/batch-sheets) of an Excel batch or of chosen runs. */
  const sendMergedFile = async (reply: FastifyReply, runs: BatchExportRows, filename: string) => {
    const file = await buildBatchExport(batchExportData(runs, await activeKeywords(ctx.db)), { font: "Microsoft YaHei", escapeFormulas: true });
    return reply.header("content-disposition", `attachment; filename="${filename}"`)
      .header("cache-control", "private, no-store").header("x-content-type-options", "nosniff")
      .type(EXPORT_CONTENT_TYPES.xlsx)
      .send(file);
  };
  return {
    preview_excel_runs: async request => {
      const body = request.body as z.infer<typeof ExcelPreviewRequest>;
      if (!body.filename.toLowerCase().endsWith(".xlsx")) throw new ApiError(422, "Chỉ nhận file .xlsx. Hãy lưu lại file .xls thành .xlsx.", "INVALID_INPUT");
      try {
        const rows = await readExcelRunInput(Buffer.from(body.content_base64, "base64"));
        return { rows: resolveExcelRows(rows, await activeKeywords(ctx.db)), errors: [] };
      } catch (error) {
        throw new ApiError(422, error instanceof Error ? error.message : "Không đọc được Excel.", "INVALID_INPUT");
      }
    },
    download_batch_export: async (request, reply) => {
      const { batch_id: batchId } = request.params as { batch_id: string };
      // Runs are private to their creator (as everywhere else): another user's batch does not exist here.
      const batch = await loadBatchExport(ctx.db, batchId, currentUser(request).id);
      if (!batch) throw new ApiError(404, "Không tìm thấy đợt Excel này trong các lần chạy của bạn.", "NOT_FOUND");
      return sendMergedFile(reply, batch, `nguon-tim-duoc-${batch.createdAt.toISOString().slice(0, 10)}-${batchId.slice(0, 8)}.xlsx`);
    },
    download_combined_export: async (request, reply) => {
      const ids = (request.query as { run_ids: string }).run_ids.split(",").map(Number);
      const runs = await loadCombinedExport(ctx.db, ids, currentUser(request).id);
      if (!runs) throw new ApiError(404, "Có lần chạy không tồn tại hoặc không phải của bạn.", "NOT_FOUND");
      return sendMergedFile(reply, runs, `nguon-tim-duoc-run-${[...new Set(ids)].join("-").slice(0, 60)}.xlsx`);
    },
    create_excel_batch: async (request, reply) => {
      const body = request.body as z.infer<typeof ExcelBatchCreate>;
      const user = currentUser(request);
      const key = (request.headers as { "idempotency-key"?: string })["idempotency-key"];
      if (!key) throw new ApiError(422, "Thiếu Idempotency-Key để tránh tạo trùng cả đợt.", "INVALID_INPUT");
      const requestSha = sha256Hex(JSON.stringify(body));
      const resolved = resolveExcelRows(body.rows, await activeKeywords(ctx.db));
      const errors = resolved.flatMap(item => item.errors.map(message => ({ path: `body.rows.${item.row.row_number}`, message: `Dòng ${item.row.row_number}: ${message}` })));
      if (errors.length) throw new ApiError(422, "Sửa các dòng lỗi rồi tạo lại đợt. Chưa tạo lần chạy nào.", "INVALID_INPUT", { errors });
      const runs = resolved.map(item => item.run!);
      // Credentials / source configuration checked before any run is written.
      const selectedSources = [...new Set(runs.flatMap(run => run.sources!))];
      const sourceConfig = sourcesConfigSchema.parse(await activeConfigBody(ctx.db, "sources"));
      for (const source of selectedSources) if (!(sourceConfig as Record<string, { enabled?: boolean } | undefined>)[source]?.enabled) throw new ApiError(422, `Nguồn ${source} đang tắt trong cấu hình. Bật nguồn trước khi tạo đợt.`, "INVALID_INPUT");
      await checkRunInput(ctx, request, { ...runs[0]!, sources: selectedSources, alibaba1688_api: body.alibaba1688_api });
      const result = await ctx.db.transaction().execute(async tx => {
        if (!(await claimIdempotent(tx, { userId: user.id, endpoint: "create_excel_batch", key, requestSha }))) {
          const previous = await findIdempotent(tx, user.id, "create_excel_batch", key);
          if (!previous || previous.requestSha !== requestSha) throw new ApiError(422, "Khóa tạo đợt đã dùng cho nội dung khác.", "IDEMPOTENCY_CONFLICT");
          return { replay: true, response: previous.response };
        }
        const batchId = randomUUID();
        const ids: number[] = [];
        for (const [index, run] of runs.entries()) {
          const id = await createRun(tx, {
            brandKeys: run.brand_keys, cityKey: run.city_key, supplierTypes: run.supplier_types,
            extraKeywords: run.extra_keywords, sources: run.sources!, mode: "batch", createdBy: user.id,
            criteria: {
              alibaba1688_api: run.sources!.includes("alibaba1688") ? body.alibaba1688_api : undefined,
              max_queries_per_source: body.max_queries_per_source,
              unlimited_serp_queries: body.unlimited_serp_queries,
              serp_limits: { max_raw_urls: body.max_raw_urls, depth_per_query: body.depth_per_query, depth_by_source: { baidu: body.baidu_depth, bing_cn: body.bing_depth }, allocation: body.allocation, quota_basis: "unique" },
              excel_batch: { id: batchId, name: body.name, row_number: body.rows[index]!.row_number, product: body.rows[index]!.product, max_concurrent: body.max_concurrent },
            },
          });
          ids.push(id);
          await addJob(tx, "keyword_wave", { runId: id }, { queueName: `run:${id}`, maxAttempts: 5, priority: -10 });
          await appendRunEvent(tx, id, { type: "run.status_changed", run_id: id, status: "queued" });
        }
        const response = { batch_id: batchId, name: body.name, run_ids: ids };
        await saveIdempotent(tx, { userId: user.id, endpoint: "create_excel_batch", key, requestSha, statusCode: 201, response });
        return { replay: false, response };
      });
      if (result.replay) reply.code(200);
      return result.response;
    },
  };
}
