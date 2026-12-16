import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { nexscopeOptions, nexscopeSecretName, urlSha256 } from "@sourcinghub/core";
import { addJob, appliedNexscope, deferQuery, failNexscope, finishQueryAttempt, getRun, insertClaims, lockNexscopeReceipt, markQueryRunning, patchCheckpoint, receiveNexscope, recordEvidence, reserveNexscope, setHitStatus, upsertHit, type QueryLogRecord, type RunRecord } from "@sourcinghub/db";
import { evidenceKey, spoolEvidence, NexscopeClient, NexscopeError, type NexscopePage, type NexscopeProduct } from "@sourcinghub/infra";
import { sql } from "kysely";
import type { WorkerDeps } from "../deps.ts";
import type { RunConfig } from "../run-config.ts";
import { reschedule } from "../guard.ts";
import { TASKS } from "./names.ts";
import { candidate1688, shop1688 } from "./alibaba1688.ts";
import { matches1688Content } from "./alibaba1688-trace.ts";

const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
const clean = (v: unknown) => typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").slice(0, 2000) : "";

/** Only explicit non-finished-product evidence is rejected. Uncertainty stays in the longlist. */
export function nonFinishedCosmetics(title: string, query: string): boolean {
  if (!/口红|唇膏|面膜|洗面奶|洁面|护肤|化妆|粉底|精华|卸妆/.test(query)) return false;
  return /灌装机|搅拌机|生产设备|生产机器|口红模具|唇膏模具|空管|空瓶|包装盒|包装材料|化妆品原料|口红原料|唇膏原料|色粉原料/.test(title);
}

/** Runs one paid page at most. All automatic retries reuse a durable, sanitized receipt. */
export async function discoverNexscopePage(deps: WorkerDeps, run: RunRecord, ql: QueryLogRecord, config: RunConfig): Promise<void> {
  const options = nexscopeOptions(run.criteria ?? {})!;
  const state = object(ql.checkpoint);
  const api = object(state.nexscope);
  const page = Number(api.next_page ?? 1);
  const policy = config.sources.alibaba1688.nexscope;
  const finish = async (detail: string, code: string, failed = false, skipped = false) => {
    const urls = strings(state.urls);
    // Already saved candidates survive provider/quota failures; enrichment can still proceed.
    const enrich = options.enrich && urls.length > 0;
    await deps.db.transaction().execute(async tx => {
      await patchCheckpoint(tx, ql.id, { searched: true, nexscope: { ...api, done: true, stop_reason: code }, ...(failed && enrich ? { company_search_error: detail } : {}) });
      await finishQueryAttempt(tx, ql.id, { status: enrich ? "scheduled" : failed ? "error" : skipped ? "skipped" : "ok", attempt: enrich ? "rescheduled" : failed ? "error" : skipped ? "skipped" : "ok", reasonCode: code, reasonDetail: detail, resultCount: Number(state.result_count ?? 0), startedAt: new Date() });
      if (enrich) await reschedule(tx, TASKS.discover1688, { queryLogId: ql.id }, 2);
      await addJob(tx, TASKS.runProgress, { runId: run.id }, { jobKey: `progress:${run.id}`, jobKeyMode: "preserve_run_at" });
    });
  };
  if (!policy.enabled) return finish("Nexscope đang tắt trong cấu hình nguồn.", "PROVIDER_ERROR", true);
  const owner = await deps.db.selectFrom("run").select("created_by").where("id", "=", String(run.id)).executeTakeFirst();
  if (!owner?.created_by || !deps.secrets) return finish("Thiếu chủ sở hữu run hoặc kho khóa mã hóa.", "PROVIDER_ERROR", true);
  const key = await deps.secrets.get(nexscopeSecretName(owner.created_by));
  if (!key) return finish("Chưa cấu hình khóa Nexscope riêng cho tài khoản tạo run.", "PROVIDER_ERROR", true);
  if (ql.queryText.length > 50 || !/\p{Script=Han}/u.test(ql.queryText)) return finish("Nexscope cần từ khóa tiếng Trung, tối đa 50 ký tự. Không tự cắt từ khóa để tránh sai sản phẩm.", "CONTENT_MISMATCH", true);
  await patchCheckpoint(deps.db, ql.id, { nexscope: { ...api, next_page: page, done: false } });
  const reservation = await reserveNexscope(deps.db, {
    runId: run.id, queryId: ql.id, page, credentialHash: createHash("sha256").update(key).digest("hex"),
    maxQueries: options.max_queries, maxShops: options.max_shops,
  });
  if (reservation.kind === "wait") {
    await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, 5);
    return deferQuery(deps.db, ql.id, { reasonDetail: "Nexscope: chờ lượt gọi của tài khoản (không dùng quota DataForSEO).", delayS: 5 });
  }
  if (reservation.kind === "stop") {
    const detail = reservation.reason === "AMBIGUOUS_SUBMIT"
      ? "Chưa gửi request mới: request trước bị lỗi hoặc chưa rõ kết quả. Kiểm tra tài khoản Nexscope; không tự gửi lại request có thể đã tính phí. Không phải giới hạn credit nội bộ."
      : reservation.reason === "URL_QUOTA_REACHED"
        ? "Đã đạt số truy vấn hoặc mục tiêu shop Nexscope của bộ; giữ các ứng viên đã lưu."
        : "Lần chạy không còn cho phép gọi Nexscope; giữ các ứng viên đã lưu.";
    return finish(detail, reservation.reason, false, true);
  }
  let payload: NexscopePage;
  const receiptId = reservation.kind === "ready" ? reservation.id : Number(reservation.receipt.id);
  if (reservation.kind === "existing") {
    if (reservation.receipt.status === "applied") return;
    if (reservation.receipt.status !== "received") return finish("Request API trước bị lỗi hoặc chưa rõ kết quả. Không tự gửi lại; kiểm tra tài khoản trước khi tạo lần chạy mới.", "AMBIGUOUS_SUBMIT", true);
    payload = reservation.receipt.payload as NexscopePage;
  } else {
    await markQueryRunning(deps.db, ql.id, "nexscope");
    try {
      const client = deps.nexscopeClient?.(key) ?? new NexscopeClient(key);
      payload = await client.search({ keyWord: ql.queryText, pageIndex: page, pageSize: options.page_size });
      if (!await receiveNexscope(deps.db, receiptId, payload, payload.credits)) return finish("Không xác nhận được receipt của request; không gửi lại tự động.", "AMBIGUOUS_SUBMIT", true);
    } catch (error) {
      const code = error instanceof NexscopeError ? error.code : "UPSTREAM";
      await failNexscope(deps.db, receiptId, code);
      return finish(`Nexscope: ${code}. Nhà cung cấp từ chối hoặc request gặp lỗi; kiểm tra credit/quyền truy cập trên Nexscope. Không tự gửi lại request có thể đã tính phí.`, code === "RATE_LIMITED" ? "RATE_LIMITED" : code === "TIMEOUT" ? "TIMEOUT" : "PROVIDER_ERROR", true);
    }
  }
  if ((await getRun(deps.db, run.id))?.status === "cancelled") return;
  await deps.db.transaction().execute(async tx => {
    // Same order as admission/finalize: run then receipt. All inserts + checkpoint commit together.
    const lockedRun = await tx.selectFrom("run").select("status").where("id", "=", String(run.id)).forUpdate().executeTakeFirst();
    if (!lockedRun || !["running", "partial"].includes(lockedRun.status)) return;
    const receipt = await lockNexscopeReceipt(tx, receiptId);
    if (receipt?.status !== "received") return;
    const urls = [...strings(state.urls)];
    const proofs = { ...object(state.proofs) };
    const collected = new Set(strings(state.collected_shops));
    const unique = await sql<{ n: number }>`SELECT count(DISTINCT split_part(url, '/', 3))::int AS n FROM raw_hit WHERE run_id=${run.id} AND source='alibaba1688' AND url NOT LIKE 'https://detail.1688.com/%'`.execute(tx);
    let runShops = unique.rows[0]!.n;
    let added = 0, duplicates = 0, excluded = 0, unresolved = 0, uncertain = 0, overflow = 0;
    const match = (s: string, strict = false) => matches1688Content(s, ql.queryText, config.keywords, run.brandKeys, run.extraKeywords, strict ? "strict" : "candidate");
    for (const product of payload.products) {
      const title = clean(product.title);
      if (nonFinishedCosmetics(title, ql.queryText)) { excluded++; continue; }
      const rawProduct = product.asinUrl ? candidate1688(product.asinUrl) : null;
      const productUrl = rawProduct?.startsWith("https://detail.1688.com/offer/") ? rawProduct : null;
      const rawShop = product.shopUrl ? candidate1688(product.shopUrl) : null;
      const shopUrl = rawShop && shop1688(rawShop) ? rawShop : null;
      const matched = match(title);
      if (!matched) uncertain++;
      if (!shopUrl) {
        unresolved++;
        // Keep product-only results unresolved; never fabricate a seller URL.
        if (productUrl) {
          const hit = await upsertHit(tx, run.id, { source: "alibaba1688", url: productUrl, urlSha256: urlSha256(productUrl), title }, ql.id);
          if (hit.created) {
            // Keep unresolved products for review. Only enrich identified shops,
            // so unresolved seller expansion cannot bypass the configured shop caps.
            await setHitStatus(tx, hit.id, "skipped");
          }
        }
        continue;
      }
      if (!collected.has(shopUrl) && collected.size >= options.max_shops_per_query) {
        overflow++;
        continue;
      }
      const previous = await tx.selectFrom("raw_hit").select("id").where("run_id", "=", String(run.id)).where("source", "=", "alibaba1688").where("url_sha256", "=", urlSha256(shopUrl)).executeTakeFirst();
      if (!previous && runShops >= options.max_shops) { overflow++; continue; }
      const hit = await upsertHit(tx, run.id, { source: "alibaba1688", url: shopUrl, urlSha256: urlSha256(shopUrl), title: clean(product.company) || title, snippet: title }, ql.id);
      if (hit.created) { added++; runShops++; } else duplicates++;
      collected.add(shopUrl);
      const attrs = { provider: "nexscope", stage: "api_search", query: ql.queryText, page, product_url: productUrl, shop_url: shopUrl,
        offer_id: product.offerId == null ? null : String(product.offerId), shop_id: product.shopId == null ? null : String(product.shopId),
        product_status: matched ? "matched" : "unverified", price: product.price ?? null, moq: product.quantityBegin ?? null, currency: product.currency ?? null };
      const evidenceText = JSON.stringify({ notice: "Bằng chứng từ API Nexscope; không phải nội dung browser đã truy cập hoặc xác minh pháp nhân.", run_id: run.id, ...attrs, product }, null, 2);
      const escape = (text: string) => text.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
      const html = `<article><h1>Bằng chứng API Nexscope</h1><pre>${escape(evidenceText)}</pre></article>`;
      const sha = createHash("sha256").update(html).digest("hex");
      await spoolEvidence(deps.spoolDir, sha, { "page.html.gz": gzipSync(html), "text.txt.gz": gzipSync(evidenceText), "data.json.gz": gzipSync(evidenceText) });
      const { evidenceId } = await recordEvidence(tx, { runId: run.id, rawHitId: hit.id, parentId: null, sourceType: "1688", url: productUrl ?? shopUrl, finalUrl: productUrl ?? shopUrl, domain: new URL(shopUrl).hostname, httpStatus: 200, renderMode: "api", egress: "nexscope", fetchedAt: new Date() },
        { sha256: sha, contentType: "text/html", charset: "utf-8", byteSize: Buffer.byteLength(html), textChars: evidenceText.length, keyRaw: evidenceKey(sha, "page.html.gz"), keyText: evidenceKey(sha, "text.txt.gz") });
      await addJob(tx, TASKS.upload, { sha256: sha }, { jobKey: `upload:${sha}:nexscope`, maxAttempts: 25 });
      const common = { attrs, sourceType: "1688", sourceGroup: `1688:${new URL(shopUrl).hostname}`, quote: title, extractedBy: "api" as const };
      const fields: Array<[string, string]> = [["1688.shop_url", shopUrl], ["1688.product_status", matched ? "matched" : "unverified"]];
      if (title && matched) fields.push(["1688.product_match", title]);
      if (productUrl) fields.push(["1688.product_url", productUrl]);
      if (product.company) fields.push(["name", clean(product.company)]);
      fields.push(["price_info", priceText(product, productUrl)]);
      for (const brand of run.brandKeys) if (matches1688Content(title, ql.queryText, config.keywords, [brand], run.extraKeywords, "strict")) fields.push(["brands", brand]);
      await insertClaims(tx, evidenceId, new Date(), fields.map(([field, value]) => ({ ...common, field, rawValue: value, normValue: value })));
      if (hit.created && options.enrich) {
        urls.push(shopUrl);
        proofs[shopUrl] = { parent_url: productUrl ?? shopUrl, matched_text: title.slice(0, 800), ...(matched ? { shop_origin: new URL(shopUrl).origin } : {}), brand_status: match(title, true) ? "confirmed" : "unverified" };
      } else if (hit.created) await setHitStatus(tx, hit.id, "fetched");
    }
    const done = payload.products.length === 0 || page >= options.max_pages_per_query || runShops >= options.max_shops || collected.size >= options.max_shops_per_query
      || (payload.total !== null && page * options.page_size >= payload.total);
    const nextApi = { ...api, done, next_page: page + 1,
      pages: Number(api.pages ?? 0) + 1, products: Number(api.products ?? 0) + payload.products.length,
      duplicates: Number(api.duplicates ?? 0) + duplicates, excluded: Number(api.excluded ?? 0) + excluded,
      unresolved: Number(api.unresolved ?? 0) + unresolved, uncertain: Number(api.uncertain ?? 0) + uncertain,
      overflow: Number(api.overflow ?? 0) + overflow, credits: Number(api.credits ?? 0) + (payload.credits ?? 0),
      unknown_credit_calls: Number(api.unknown_credit_calls ?? 0) + (payload.credits === null ? 1 : 0), latency_ms: payload.latencyMs };
    await patchCheckpoint(tx, ql.id, { searched: done, urls, proofs, index: Number(state.index ?? 0), collected_shops: [...collected], result_count: collected.size, nexscope: nextApi });
    await appliedNexscope(tx, receiptId);
    const pending = !done || (options.enrich && urls.length > 0);
    const detail = `Nexscope trang ${page}: ${payload.products.length} sản phẩm; ${added} shop mới, ${duplicates} trùng, ${excluded} sai loại sản phẩm, ${unresolved} chưa xác định shop, ${uncertain} chưa xác minh nội dung. Thời gian API: ${payload.latencyMs} ms. Credit: ${payload.credits ?? "nhà cung cấp chưa báo; không chặn phân trang"}. ${pending ? "Tiếp tục công việc đã lên lịch." : "Đã lưu ứng viên API; chưa xác minh thông tin pháp nhân."}`;
    await finishQueryAttempt(tx, ql.id, { status: pending ? "scheduled" : "ok", attempt: pending ? "rescheduled" : "ok", resultCount: collected.size, reasonDetail: detail, startedAt: new Date() });
    if (pending) await reschedule(tx, TASKS.discover1688, { queryLogId: ql.id }, 2);
    await addJob(tx, TASKS.runProgress, { runId: run.id }, { jobKey: `progress:${run.id}`, jobKeyMode: "preserve_run_at" });
  });
}

function priceText(p: NexscopeProduct, productUrl: string | null) {
  return JSON.stringify({ product_url: productUrl, price: p.price ?? null, moq: p.quantityBegin ?? null, currency: p.currency ?? null, unit: p.unit ?? null, tiers: p.quantityPrices ?? null });
}
