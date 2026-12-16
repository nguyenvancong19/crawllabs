import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { sql } from "kysely";
import type { JobHelpers } from "graphile-worker";
import { requestRecompute } from "../pipeline.ts";
import { z } from "zod";
import { type ApifyDiagnostics, alibabaResellerDecision, searchNames, includes1688Term, apifyOptions, selectApifyCandidate, missingApifyFields, querySha256, urlSha256 } from "@sourcinghub/core";
import { addJob, markQueryRunning, insertQueries, patchCheckpoint, getRun, finishQueryAttempt, deferQuery, upsertHit, recordEvidence, insertClaims, setHitStatus } from "@sourcinghub/db";
import { ApifyError, evidenceKey, spoolEvidence } from "@sourcinghub/infra";
import type { WorkerDeps } from "../deps.ts";
import { reschedule } from "../guard.ts";
import { TASKS } from "./names.ts";
interface Receipt { status: string; actor_run_id: string | null; dataset_id: string | null; next_offset: number; result_count: number }
export function discoverApify(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers) => {
    const { queryLogId } = z.object({ queryLogId: z.int().positive() }).parse(raw);
    const q = await deps.db.selectFrom("query_log").selectAll().where("id", "=", String(queryLogId)).executeTakeFirst();
    if (!q) return;
    const run = await getRun(deps.db, Number(q.run_id));
    if (!run) return;
    if (run.status === "cancelled") {
      const receipt = (await sql<Receipt>`SELECT * FROM apify_request WHERE query_log_id=${queryLogId}`.execute(deps.db)).rows[0];
      if (!run.criteria?.apify_replay && receipt?.actor_run_id && ["running", "reading"].includes(receipt.status) && deps.apifyClient) {
        const remote = await deps.apifyClient.getRun(receipt.actor_run_id);
        if (["READY", "RUNNING"].includes(remote.status)) await deps.apifyClient.abort(receipt.actor_run_id);
        await sql`UPDATE apify_request SET status='failed',updated_at=now() WHERE query_log_id=${queryLogId}`.execute(deps.db);
      }
      return;
    }
    if (["ok", "error", "skipped"].includes(q.status)) return;
    const finish = async (detail: string, error = false, count = 0) => {
      helpers.logger.info(`apify query=${queryLogId} source=${q.source} status=${error ? "error" : "ok"} suppliers=${count}`);
      await requestRecompute(deps.db, run.id);
      await finishQueryAttempt(deps.db, queryLogId, { status: error ? "error" : "ok", attempt: error ? "error" : "ok", reasonDetail: detail, ...(error ? { reasonCode: "PROVIDER_ERROR" } : {}), resultCount: count, startedAt: new Date() });
      await addJob(deps.db, TASKS.runProgress, { runId: run.id }, { jobKey: `progress:${run.id}`, jobKeyMode: "preserve_run_at" });
    };
    const wait = async () => { await reschedule(deps.db, TASKS.discoverApify, { queryLogId }, 10, { queueName: "apify", maxAttempts: 5 }); await deferQuery(deps.db, queryLogId, { reasonDetail: "Apify đang xử lý; chờ kết quả.", delayS: 10 }); };
    const client = deps.apifyClient, adapter = deps.apifySources?.get(q.source);
    if (!client || !adapter) return finish("Chưa cấu hình APIFY_TOKEN hoặc adapter.", true);
    const options = apifyOptions(run.criteria ?? {});
    const config = await deps.configs.get(run);
    try {
      helpers.logger.info(`apify-import-v5 query=${queryLogId} replay=${!!run.criteria?.apify_replay}`);
      await markQueryRunning(deps.db,queryLogId,"apify");
      const input = adapter.input({ keyword: q.query_text, maxResults: options.max_results });
      const admitted = await deps.db.transaction().execute(async tx => {
        const active = await tx.selectFrom("run").select("status").where("id", "=", String(run.id)).forUpdate().executeTakeFirst();
        if (!active || !["running", "partial"].includes(active.status)) return false;
        if (run.criteria?.apify_replay) {
          const saved = (await sql<Receipt>`SELECT * FROM apify_request WHERE query_log_id=${queryLogId}`.execute(tx)).rows[0];
          if (!saved?.actor_run_id || saved.actor_run_id !== (run.criteria.apify_replay as Record<string,unknown>).actor_run_id) throw new ApifyError("REPLAY_RECEIPT_MISSING");
          return false;
        }
        const row = await sql`INSERT INTO apify_request(query_log_id,status) VALUES(${queryLogId},'submitting') ON CONFLICT DO NOTHING RETURNING query_log_id`.execute(tx);
        return row.rows.length > 0;
      });
      if (admitted) {
        helpers.logger.info(`apify submitting query=${queryLogId} actor=${adapter.actor}`);
        const started = await client.start(adapter.actor, input);
        await sql`UPDATE apify_request SET status='running',actor_run_id=${started.id},dataset_id=${started.defaultDatasetId ?? null},updated_at=now() WHERE query_log_id=${queryLogId}`.execute(deps.db);
        return wait();
      }
      const receipt = (await sql<Receipt>`SELECT * FROM apify_request WHERE query_log_id=${queryLogId}`.execute(deps.db)).rows[0];
      if (!receipt) return;
      if (receipt.status === "submitting") {
        const stale = await sql`UPDATE apify_request SET status='uncertain' WHERE query_log_id=${queryLogId} AND status='submitting' AND created_at < now()-interval '2 minutes' RETURNING query_log_id`.execute(deps.db);
        if (!stale.rows.length) return wait();
        return finish("Chưa rõ Apify đã nhận lệnh chạy hay chưa. Kiểm tra Apify Console; hệ thống không tự gửi lại lệnh có thể tính phí.", true);
      }
      if (["uncertain", "failed"].includes(receipt.status)) return finish("Tác vụ Apify cần kiểm tra trên Console; không tự tạo tác vụ thay thế.", true);
      if (receipt.status === "applied") return finish("Đã lưu dữ liệu Apify.", false, receipt.result_count);
      if (!receipt.actor_run_id) throw new ApifyError("RECEIPT");
      const external = await client.getRun(receipt.actor_run_id);
      await addJob(deps.db,TASKS.apifyCostSync,{}, {jobKey:"apify-cost-sync",queueName:"apify-cost",maxAttempts:5});
      if (["READY", "RUNNING", "TIMING-OUT", "ABORTING"].includes(external.status)) return wait();
      if (external.status !== "SUCCEEDED" || !external.defaultDatasetId) {
        await sql`UPDATE apify_request SET status='failed',updated_at=now() WHERE query_log_id=${queryLogId}`.execute(deps.db);
        return finish(`Apify kết thúc với trạng thái ${external.status}; dữ liệu đã lưu được giữ lại.`, true, receipt.result_count);
      }
      const maxItems = q.source === "apify_1688_wholesale" ? 1 : options.max_results;
      const limit = Math.min(50, maxItems - receipt.next_offset);
      const rows = limit > 0 ? await client.items(external.defaultDatasetId, receipt.next_offset, limit) : [];
      const stats: Record<string, number> = {received:rows.length, kept:0, manufacturing:0, unknown_role:0, role_unverified:0, missing_supplier:0, no_brand:0, invalid_url:0};
      const skipped: Array<{url:string; reason_code:string; reason_detail:string; final_url:null; http_status:null; skipped_at:string; profile_id:null}> = [];
      const diagnostics: ApifyDiagnostics["results"] = [];
      const candidates = rows.flatMap((row,rowIndex) => {
        try {
          const mapped = adapter.map(row);
          const brandText = mapped.productTitle ?? "";
          const brands = run.brandKeys.filter(key => (config.keywords.brands[key] ? searchNames(config.keywords.brands[key]!) : [key]).some(alias => includes1688Term(brandText, alias)));
          if (q.source === "apify_alibaba") {
            const decision = run.brandKeys.some(k => k.startsWith("product:")) && mapped.shopUrl && mapped.supplierName ? {keep:true,code:"PRODUCT_CANDIDATE",reason:"Ứng viên theo sản phẩm, cần xác minh năng lực."} : alibabaResellerDecision(mapped);
            if (decision.keep && decision.code === "ROLE_UNVERIFIED" && brands.length) stats.role_unverified!++;
            const code = !decision.keep ? decision.code : !brands.length ? "NO_BRAND" : null;
            if (code) {
              stats[code.toLowerCase()] = (stats[code.toLowerCase()] ?? 0) + 1;
              diagnostics.push({row:receipt.next_offset+rowIndex+1,status:"excluded",code,reason:code === "NO_BRAND" ? "Chưa thấy brand mục tiêu trong tiêu đề sản phẩm; chưa tạo hồ sơ." : decision.reason,product_url:mapped.productUrl,shop_url:mapped.shopUrl,title:mapped.productTitle,supplier_name:mapped.supplierName});
              skipped.push({url:mapped.productUrl, reason_code:"CONTENT_MISMATCH", reason_detail:code === "NO_BRAND" ? "Loại: tiêu đề sản phẩm không có brand mục tiêu; không dùng từ khóa tìm kiếm làm bằng chứng brand." : decision.reason,final_url:null,http_status:null,skipped_at:new Date().toISOString(),profile_id:null});
              return [];
            }
          }
          diagnostics.push({row:receipt.next_offset+rowIndex+1,status:"kept",code:mapped.shopUrl?"MAPPED":"MISSING_SHOP",reason:mapped.shopUrl?"Đã map ứng viên; hồ sơ Longlist còn qua bước tổng hợp/brand/khu vực.":"Đã nhận sản phẩm nhưng thiếu shop; giữ bằng chứng, chưa tạo supplier.",product_url:mapped.productUrl,shop_url:mapped.shopUrl,title:mapped.productTitle,supplier_name:mapped.supplierName});
          stats.kept!++;
          return [{...selectApifyCandidate(mapped), matchedBrands:brands}];
        } catch (error) { if (error instanceof ApifyError && error.code === "PRODUCT_URL") { stats.invalid_url!++; diagnostics.push({row:receipt.next_offset+rowIndex+1,status:"invalid",code:"PRODUCT_URL",reason:"Không map được URL sản phẩm từ dòng dataset; xem JSON gốc để đối chiếu schema.",product_url:null,shop_url:null,title:null,supplier_name:null}); return []; } throw error; }
      });
      const prepared = await Promise.all(candidates.map(async candidate => {
        const text = JSON.stringify({ provider: q.source, actor: adapter.actor, actorRunId: external.id, candidate });
        const html = `<pre>${text.replace(/[&<>]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]!)}</pre>`;
        const sha = createHash("sha256").update(html).digest("hex");
        await spoolEvidence(deps.spoolDir, sha, { "page.html.gz": gzipSync(html), "text.txt.gz": gzipSync(text) });
        return { candidate, text, html, sha };
      }));
      let committed = false;
      let total = receipt.result_count;
      const done = rows.length < limit || receipt.next_offset + rows.length >= maxItems;
      await deps.db.transaction().execute(async tx => {
        const active = await tx.selectFrom("run").select("status").where("id", "=", String(run.id)).forUpdate().executeTakeFirst();
        if (!active || !["running", "partial"].includes(active.status)) return;
        const current = (await sql<Receipt>`SELECT * FROM apify_request WHERE query_log_id=${queryLogId} FOR UPDATE`.execute(tx)).rows[0];
        if (!current || current.next_offset !== receipt.next_offset || current.status === "applied") return;
        for (const { candidate: c, text, html, sha } of prepared) {
          const hit = await upsertHit(tx, run.id, { source: q.source, url: c.shopUrl ?? c.productUrl, urlSha256: urlSha256(c.shopUrl ?? c.productUrl), title: c.supplierName ?? c.productTitle }, queryLogId);
          const is1688 = q.source !== "apify_alibaba";
          const sourceType = is1688 ? "1688" as const : "directory" as const;
          const group = c.shopUrl ? `${is1688 ? "1688" : "dir:alibaba"}:${c.shopUrl.includes("memberId=") ? c.shopUrl : new URL(c.shopUrl).hostname}` : `dir:unresolved:${urlSha256(c.productUrl)}`;
          const { evidenceId } = await recordEvidence(tx, { runId: run.id, rawHitId: hit.id, parentId: null, sourceType, url: c.productUrl, finalUrl: c.productUrl, domain: new URL(c.shopUrl ?? c.productUrl).hostname, httpStatus: null, renderMode: "api", egress: "apify", fetchedAt: new Date() }, { sha256: sha, contentType: "text/html", charset: "utf-8", byteSize: Buffer.byteLength(html), textChars: text.length, keyRaw: evidenceKey(sha, "page.html.gz"), keyText: evidenceKey(sha, "text.txt.gz") });
          await addJob(tx, TASKS.upload, { sha256: sha }, { jobKey: `upload:${sha}:apify`, maxAttempts: 25 });
          // Product-only rows remain evidence, never manufacture a supplier identity.
          if (c.shopUrl) {
            const fields: Array<[string, string]> = [["supplier_url", c.shopUrl], ["price_info", JSON.stringify({ moq: c.moq, tiers: c.priceTiers, product_url: c.productUrl })]];
            if (is1688) fields.push(["1688.shop_url", c.shopUrl], ["1688.product_url", c.productUrl], ["1688.product_status", "unverified"]);
            if (c.supplierName) fields.push(["company_name", c.supplierName], ["name", c.supplierName]);
            const supplier = c.metadata.supplier as Record<string, unknown>;
            for (const [key, field] of [["legalName","legal_name"],["address","address"],["phone","phone"],["email","email"]] as const) if (typeof supplier[key] === "string") fields.push([field,supplier[key]]);
            if (c.source === "apify_alibaba") {
              for (const brand of c.matchedBrands) fields.push(["brands",brand]);
              if (supplier.businessType) fields.push(["self_described_type",String(supplier.businessType)]);
            }
            if (c.country) fields.push(["country", c.country]);
            await insertClaims(tx, evidenceId, new Date(), fields.map(([field, value]) => ({ field, rawValue: value, normValue: value, quote: c.productTitle ?? c.supplierName ?? "", attrs: { provider: q.source, actor_run_id: external.id, supplier_id: c.supplierId, product_url: c.productUrl }, sourceType, sourceGroup: group, extractedBy: "api" as const })));
          }
          // Reuse browser-host's existing 1688 profile/login/rate-limit workflow.
          const missing = missingApifyFields(c);
          if (options.browser_enrich && is1688 && missing.length) {
            const target = c.shopUrl && !c.shopUrl.includes("memberId=") ? c.shopUrl : c.productUrl;
            const used = await tx.selectFrom("query_log").select("id").where("run_id", "=", String(run.id)).where("source", "=", "alibaba1688").where("origin", "=", "manual").execute();
            if (used.length < options.max_browser_shops) {
              const enrichment = await insertQueries(tx, run.id, [{source:"alibaba1688", text:target, textSha256:querySha256(c.shopUrl ?? target), origin:"manual"}]);
              for (const child of enrichment) {
                await patchCheckpoint(tx, child.id, { searched:true, urls:[target], index:0, result_count:1, apify_enrichment:true, missing_fields:missing, proofs: { [target]: {parent_url:c.productUrl, matched_text:c.productTitle ?? "", brand_status:"unverified"} } });
                await addJob(tx, TASKS.discover1688, {queryLogId:child.id}, {jobKey:`apify-enrich:${child.id}`, maxAttempts:5});
              }
            }
          }
          await setHitStatus(tx, hit.id, c.shopUrl ? "fetched" : "skipped");
          if (hit.created && c.shopUrl) total++;
        }
        const checkpointRow = await tx.selectFrom("query_log").select("checkpoint").where("id","=",String(queryLogId)).executeTakeFirstOrThrow();
        const checkpoint = (checkpointRow.checkpoint ?? {}) as Record<string, unknown>;
        const previous = (checkpoint.apify_filter ?? {}) as Record<string, number>;
        const summary = Object.fromEntries(Object.entries(stats).map(([key,value])=>[key,(previous[key] ?? 0)+value]));
        const previousDiag = checkpoint.apify_diagnostics as ApifyDiagnostics | undefined;
        const allResults = [...(previousDiag?.results ?? []),...diagnostics].slice(0,500);
        const receiptDiag:ApifyDiagnostics = {version:5,actor_run_id:external.id,dataset_id:external.defaultDatasetId!,received:summary.received??0,kept:summary.kept??0,excluded:allResults.filter(row=>row.status==="excluded").length,invalid:summary.invalid_url??0,results:allResults};
        await patchCheckpoint(tx,queryLogId,{apify_diagnostics:receiptDiag,apify_filter:summary,url_skips:[...(Array.isArray(checkpoint.url_skips) ? checkpoint.url_skips : []),...skipped].slice(0,500)});
        await sql`UPDATE apify_request SET status=${done ? "applied" : "reading"},next_offset=${receipt.next_offset + rows.length},result_count=${total},dataset_id=${external.defaultDatasetId},updated_at=now() WHERE query_log_id=${queryLogId}`.execute(tx);
        committed = true;
      });
      if (!committed) return;
      await requestRecompute(deps.db, run.id);
      const latest = await deps.db.selectFrom("query_log").select("checkpoint").where("id","=",String(queryLogId)).executeTakeFirstOrThrow();
      const counts = ((latest.checkpoint as Record<string, unknown> | null)?.apify_filter ?? stats) as Record<string,number>;
      const detail = `Apify: nhận ${counts.received ?? 0} sản phẩm; giữ ${counts.kept ?? 0}; loại chào gia công/OEM/ODM ${counts.manufacturing ?? 0}; giữ chờ xác minh loại hình ${counts.role_unverified ?? 0}; thiếu supplier ${counts.missing_supplier ?? 0}; sai/thiếu brand ${counts.no_brand ?? 0}; URL sai ${counts.invalid_url ?? 0}; ${total} shop mới. Chưa xác minh ủy quyền/cấp đại lý.`;
      helpers.logger.info(detail);
      if (done) return finish(detail, (counts.received ?? 0) > 0 && counts.invalid_url === counts.received, total);
      return wait();
    } catch (error) {
      const code = error instanceof ApifyError ? error.code : "INTERNAL";
      helpers.logger.warn(`apify query=${queryLogId} code=${code}`);
      if (["NETWORK", "TIMEOUT", "RATE_LIMITED", "INTERNAL"].includes(code) || (error instanceof ApifyError && (error.status ?? 0) >= 500)) {
        if (helpers.job.attempts < helpers.job.max_attempts) throw new ApifyError(code);
      }
      if (code === "AMBIGUOUS_SUBMIT") await sql`UPDATE apify_request SET status='uncertain',updated_at=now() WHERE query_log_id=${queryLogId} AND status='submitting'`.execute(deps.db);
      await finish(`Apify: ${code}. Kiểm tra cấu hình hoặc tác vụ trên Apify Console.`, true);
    }
  };
}
