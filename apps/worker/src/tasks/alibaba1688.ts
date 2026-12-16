/** 1688 discovery and shop extraction, exclusively through registered browser-host profiles. */
import { nexscopeOptions } from "@sourcinghub/core";
import { discoverNexscopePage } from "./nexscope-discovery.ts";
import { gzipSync } from "node:zlib";
import { bucketOf, normalizeUrl, relevanceTermsFor, urlSha256 } from "@sourcinghub/core";
import {
  acquireProfileLease, addJob, deferQuery, enqueueExtract, finishQueryAttempt, getHit, getQueryLog, getRun,
  insertClaims, markQueryRunning, openProfileTask, patchCheckpoint, recordEvidence,
  releaseProfileLease, secondsFromNow, setHitStatus, setShotStatus, upsertHit,
  type QueryLogRecord, type RunRecord,
} from "@sourcinghub/db";
import { evidenceKey, hostClient, spoolEvidence, startProfile, type Browser1688Page } from "@sourcinghub/infra";
import { analyzePage } from "@sourcinghub/sources";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";
import { sql } from "kysely";
import type { WorkerDeps } from "../deps.ts";
import { gate, jitter, reschedule } from "../guard.ts";
import { notifyTaskOpened } from "../notify-task.ts";
import { requestRecompute } from "../pipeline.ts";
import type { RunConfig } from "../run-config.ts";
import { TASKS } from "./names.ts";
import { toWebp } from "./render.ts";
import { needsHuman1688, page1688Issue, type Url1688Issue } from "./alibaba1688-outcome.ts";
import { save1688Candidate } from "./alibaba1688-candidate.ts";
import { matches1688Content, matchedPageText, same1688Target, sellerLinks, identity1688 } from "./alibaba1688-trace.ts";

const payloadSchema = z.object({ queryLogId: z.int().positive() });
const stateSchema = z.object({
  profile_id: z.number().nullish(),
  searched: z.boolean().default(false),
  search_page: z.int().min(1).max(50).default(1),
  search_seen: z.array(z.string()).default([]),
  company_search_error: z.string().optional(),
  urls: z.array(z.string()).default([]),
  index: z.int().default(0),
  result_count: z.int().default(0),
  collected_shops: z.array(z.string()).default([]),
  handling_attempts: z.int().min(0).default(0),
  page_visits: z.int().min(0).default(0),
  wait_count: z.int().min(0).default(0),
  deadline: z.string().optional(),
  proofs: z.record(z.string(), z.object({ parent_url: z.string(), matched_text: z.string(), shop_origin: z.string().optional(), brand_status: z.enum(["confirmed", "unverified"]).optional() })).default({}),
  url_skips: z.array(z.object({ url: z.string(), final_url: z.string().nullable(), reason_code: z.string(), reason_detail: z.string(), http_status: z.number().int().nullable(), skipped_at: z.string(), profile_id: z.number().nullable(), stage: z.literal("human_required").optional() })).default([]),
}).loose();
type State = z.infer<typeof stateSchema>;
const TERMINAL = new Set(["ok", "error", "blocked", "skipped"]);
const PORTALS = new Set(["www", "s", "detail", "work", "login", "passport", "member", "cbu", "sale", "search", "page", "view", "m", "winport", "buy", "cart"]);

export function shop1688(value: string): boolean {
  try {
    const u = new URL(value);
    const sub = u.hostname.slice(0, -".1688.com".length);
    return u.hostname.endsWith(".1688.com") && !PORTALS.has(sub) && /^[a-z0-9-]+$/.test(sub);
  } catch { return false; }
}
export function candidate1688(value: string): string | null {
  try {
    const u = new URL(value);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || u.port) return null;
    if (!shop1688(value) && !(u.hostname === "detail.1688.com" && /^\/offer\/\d+\.html$/.test(u.pathname))) return null;
    u.protocol = "https:"; u.search = ""; u.hash = "";
    if (shop1688(value)) u.pathname = "/";
    return normalizeUrl(u.toString());
  } catch { return null; }
}
export function search1688Url(keyword: string, page = 1): string {
  const u = new URL("https://s.1688.com/company/company_search.htm");
  u.searchParams.set("keywords", keyword); u.searchParams.set("charset", "utf8");
  if (page > 1) u.searchParams.set("beginPage", String(page));
  return u.toString();
}

async function storePage(deps: WorkerDeps, run: RunRecord, ql: QueryLogRecord, data: Browser1688Page, hitId: number | null, config: RunConfig, search: boolean, productShop?: string) {
  const keywords = { ...config.keywords, brands: Object.fromEntries(run.brandKeys.flatMap(key => config.keywords.brands[key] ? [[key, config.keywords.brands[key]!]] : [])) };
  // Include the capture in the content hash so a reused HTML shell cannot overwrite a different result set.
  const captured = data.company_search ? JSON.stringify(data.company_search).replaceAll("<", "\\u003c") : null;
  const body = Buffer.from((data.content_html ?? data.html) + (captured ? `<script type="application/json" data-crawllabs-company-search>${captured}</script>` : ""));
  const page = analyzePage({ url: data.final_url, finalUrl: data.final_url, status: data.http_status, body, contentType: "text/html; charset=utf-8", headers: {}, redirects: [] }, {
    config: config.sources.website, terms: relevanceTermsFor(config.keywords, { brandKeys: run.brandKeys, cityKey: run.cityKey, supplierTypes: run.supplierTypes }), keywords,
    followSubpages: false, remainingPages: 0,
    riskPatterns: config.risk.rules.flatMap((r) => typeof r.when.any_claim_or_text_matches === "string" ? [r.when.any_claim_or_text_matches] : []),
  });
  await spoolEvidence(deps.spoolDir, page.sha256, { ...page.files, ...(captured ? { "data.json.gz": gzipSync(captured) } : {}) });
  let shot = false;
  if (data.screenshot) {
    const images = await toWebp(Buffer.from(data.screenshot, "base64"), config.sources.website.screenshot.max_height_px, config.sources.website.screenshot.quality);
    await spoolEvidence(deps.spoolDir, page.sha256, { "shot.webp": images.shot, "shot-thumb.webp": images.thumb });
    shot = true;
  }
  await deps.db.transaction().execute(async (tx) => {
    // A crash before the checkpoint is safe: a completed hit never inserts duplicate evidence.
    if (hitId !== null && (await getHit(tx, hitId))?.fetchStatus !== "pending") return;
    const fetchedAt = new Date();
    const { evidenceId } = await recordEvidence(tx, { runId: run.id, rawHitId: hitId, parentId: null, sourceType: "1688", url: data.final_url, finalUrl: data.final_url, domain: new URL(data.final_url).hostname, httpStatus: data.http_status, renderMode: "cdp", egress: "browser-host", fetchedAt }, {
      sha256: page.sha256, contentType: "text/html", charset: "utf-8", byteSize: body.length, textChars: page.text.length,
      keyRaw: evidenceKey(page.sha256, "page.html.gz"), keyText: evidenceKey(page.sha256, "text.txt.gz"), simhash: page.simhash,
    });
    if (shot) await setShotStatus(tx, page.sha256, "done", { shot: evidenceKey(page.sha256, "shot.webp"), thumb: evidenceKey(page.sha256, "shot-thumb.webp") });
    await addJob(tx, TASKS.upload, { sha256: page.sha256 }, { jobKey: `upload:${page.sha256}:1688`, maxAttempts: 25 });
    if (hitId !== null) await setHitStatus(tx, hitId, data.http_status >= 400 ? "blocked" : "fetched");
    // A search list contains multiple businesses. Extract only from individual shop/profile pages.
    if (!search && (shop1688(data.final_url) || productShop) && page.verdict.kind === "ok") {
      const origin = productShop ?? new URL(data.final_url).origin;
      const sourceGroup = `1688:${new URL(origin).hostname}`;
      const claims = productShop ? page.claims.filter(c => c.field === "brands") : page.claims;
      await insertClaims(tx, evidenceId, fetchedAt, [...claims, { field: "1688.shop_url", rawValue: origin + "/", normValue: origin + "/", attrs: { parent_url: data.final_url }, quote: productShop ? data.links.find(link => link.url.startsWith(origin + "/"))?.text || origin : page.title ?? origin }].map((c) => ({ ...c, sourceType: "1688", sourceGroup, extractedBy: "rules" as const })));
      if (!productShop) await enqueueExtract(tx, run.id, evidenceId);
      await addJob(tx, TASKS.extractFlush, { runId: run.id }, { jobKey: `extract:${run.id}`, jobKeyMode: "preserve_run_at", runAt: secondsFromNow(5), maxAttempts: 5 });
    }
    await addJob(tx, TASKS.runProgress, { runId: ql.runId }, { jobKey: `progress:${ql.runId}`, jobKeyMode: "preserve_run_at" });
  });
}

/** Unrecoverable page errors may be skipped; login/CAPTCHA are handed to a person instead. */
async function skipUrl(deps: WorkerDeps, ql: QueryLogRecord, state: State, input: {
  url: string; hitId: number | null; profileId: number; issue: Url1688Issue;
  page?: Browser1688Page; startedAt: Date; delayS: number;
}) {
  const next = { ...state, handling_attempts: 0, index: state.searched ? state.index + 1 : state.index };
  const entry = { url: input.url, final_url: input.page?.final_url ?? null, reason_code: input.issue.code, reason_detail: input.issue.detail.slice(0, 1_000), http_status: input.page?.http_status || null, skipped_at: new Date().toISOString(), profile_id: input.profileId };
  next.url_skips = [...state.url_skips.filter((item) => item.url !== input.url), entry];
  const more = state.searched && next.index < next.urls.length;
  const terminalStatus = state.searched && state.result_count > 0 ? "ok" : input.page && [401, 403, 429].includes(input.page.http_status) ? "blocked" : "error";
  const detail = `Không xử lý được trang; bỏ qua ${input.url}: ${entry.reason_detail}. ${more ? "Tiếp tục URL tiếp theo." : "Đã xử lý hết URL của truy vấn; tiếp tục các truy vấn khác."}`;
  await deps.db.transaction().execute(async (tx) => {
    if (input.hitId !== null && (await getHit(tx, input.hitId))?.fetchStatus === "pending") await setHitStatus(tx, input.hitId, "skipped");
    await patchCheckpoint(tx, ql.id, next);
    await finishQueryAttempt(tx, ql.id, { status: more ? "scheduled" : terminalStatus, attempt: "skipped", reasonCode: input.issue.code, reasonDetail: detail, resultCount: state.result_count, startedAt: input.startedAt });
    if (more) await reschedule(tx, TASKS.discover1688, { queryLogId: ql.id }, input.delayS);
    await addJob(tx, TASKS.runProgress, { runId: ql.runId }, { jobKey: `progress:${ql.runId}`, jobKeyMode: "preserve_run_at" });
  });
}

async function step(deps: WorkerDeps, ql: QueryLogRecord, helpers: JobHelpers) {
  const startedAt = new Date();
  const finish = (status: "ok" | "error" | "skipped" | "waiting_human" | "scheduled", reasonDetail?: string, reasonCode?: string, resultCount?: number) => finishQueryAttempt(deps.db, ql.id, { status, attempt: status === "scheduled" ? "rescheduled" : status, reasonDetail, reasonCode, resultCount, startedAt });
  const run = await getRun(deps.db, ql.runId);
  if (!run || run.status === "cancelled") return finish("skipped", "Lần chạy đã hủy", "CANCELLED");
  const config = await deps.configs.get(run);
  const cfg = config.sources.alibaba1688;
  if (!cfg.enabled) return finish("skipped", "Nguồn 1688 đang tắt");
  if (!deps.secrets) return finish("error", "Thiếu SECRETS_KEK để kết nối browser-host", "PROVIDER_ERROR");
  const state = stateSchema.parse(ql.checkpoint ?? {});
  const apiOptions = nexscopeOptions(run.criteria ?? {});
  if (!state.apify_enrichment && apiOptions && (state.nexscope as { done?: boolean } | undefined)?.done !== true) return discoverNexscopePage(deps, run, ql, config);
  const identity = identity1688(ql.queryText, config.keywords, run.brandKeys, run.extraKeywords, run.cityKey, run.supplierTypes);
  const deadline = state.deadline ?? new Date(Date.now() + cfg.human_task_timeout_h * 3_600_000).toISOString();
  if (Date.parse(deadline) <= Date.now()) return finish("error", "Hết thời gian chờ profile/đăng nhập 1688. Kiểm tra Trình duyệt & Tài khoản rồi thử lại.", "HUMAN_TIMEOUT");
  if (state.searched && state.index >= state.urls.length) return finish(state.company_search_error || (state.result_count === 0 && state.url_skips.length) ? "error" : "ok", state.company_search_error ?? (state.url_skips.length ? `Đã bỏ qua ${state.url_skips.length} URL; xem danh sách URL đã bỏ qua.` : undefined), state.company_search_error ? "COMPANY_SEARCH_PARTIAL" : undefined, state.result_count);
  if (cfg.active_hours) {
    const hours = await sql<{ allowed: boolean }>`SELECT in_active_hours(${JSON.stringify({ active_hours: cfg.active_hours })}::jsonb, now()) AS allowed`.execute(deps.db);
    if (!hours.rows[0]?.allowed) {
      await patchCheckpoint(deps.db, ql.id, { deadline });
      await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, 300);
      return deferQuery(deps.db, ql.id, { reasonDetail: "Ngoài khung giờ hoạt động của nguồn 1688", delayS: 300 });
    }
  }
  const jobId = Number(helpers.job.id);
  const lease = await deps.db.transaction().execute((tx) => acquireProfileLease(tx, { site: "alibaba1688", jobId, preferId: state.profile_id, requiredId: state.profile_id, leaseS: cfg.profiles.lease_s }));
  if (!lease) {
    await patchCheckpoint(deps.db, ql.id, { deadline });
    await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, 30);
    return deferQuery(deps.db, ql.id, { reasonDetail: "Đang chờ profile 1688 sẵn sàng trên browser-host (kiểm tra Trình duyệt & Tài khoản).", delayS: 30 });
  }
  let outcome: "ok" | "url_skipped" | "login_required" = "ok";
  let pages = 0;
  let hitId: number | null = null;
  const release = () => deps.db.transaction().execute((tx) => releaseProfileLease(tx, { profileId: lease.id, jobId, outcome, pages, captchasBeforeCooldown: cfg.captchas_before_cooldown, cooldownS: cfg.cooldown_s }));
  try {
    const wait = await gate(deps, null, [
      { key: `profile:${lease.id}:pages`, cost: 1, capacity: 1, refillPerSec: Math.min(cfg.max_pages_per_hour, lease.limits.pages_per_hour) / 3_600 },
      { key: "src:alibaba1688", cost: 1, ...bucketOf(cfg.global_rate) },
    ]);
    if (!wait.ok) {
      await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, wait.waitS);
      return deferQuery(deps.db, ql.id, { reasonDetail: "Đang chờ giới hạn tốc độ của profile", reasonCode: wait.reason, delayS: wait.waitS });
    }
    const url = state.searched ? state.urls[state.index]! : search1688Url(ql.queryText, state.search_page);
    if (state.searched) {
      const hit = await upsertHit(deps.db, run.id, { source: "alibaba1688", url, urlSha256: urlSha256(url) }, ql.id);
      hitId = hit.id;
      if ((await getHit(deps.db, hit.id))?.fetchStatus !== "pending") {
        await patchCheckpoint(deps.db, ql.id, { index: state.index + 1, handling_attempts: 0 });
        await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, 1);
        return;
      }
    }
    state.page_visits += 1;
    await patchCheckpoint(deps.db, ql.id, { profile_id: lease.id, deadline, current_url: url, page_visits: state.page_visits });
    await markQueryRunning(deps.db, ql.id, lease.hostId);
    let data: Browser1688Page;
    const handoff = async (issue: Url1688Issue, page?: Browser1688Page) => {
      if ((await getRun(deps.db, run.id))?.status === "cancelled") return finish("skipped", "Lần chạy đã hủy", "CANCELLED");
      const attempts = state.handling_attempts + 1;
      const delayS = Math.max(jitter(deps, cfg.delay_s), jitter(deps, lease.limits.delay_s));
      if (!needsHuman1688(page, attempts, cfg.page_handling_attempts)) {
        const detail = `Đang xử lý lại URL ${url} (${attempts}/${cfg.page_handling_attempts}): ${issue.detail}. URL vẫn được giữ để thử lại.`;
        await deps.db.transaction().execute(async (tx) => {
          await patchCheckpoint(tx, ql.id, { handling_attempts: attempts });
          await finishQueryAttempt(tx, ql.id, { status: "scheduled", attempt: "rescheduled", reasonCode: issue.code, reasonDetail: detail, resultCount: state.result_count, startedAt });
          await reschedule(tx, TASKS.discover1688, { queryLogId: ql.id }, delayS);
        });
        return;
      }
      if (issue.code === "CAPTCHA" || issue.code === "LOGIN_REQUIRED") {
        // Do not advance the URL cursor or mark the candidate skipped. The human task
        // reserves this profile; resolve enqueues discover_1688 at this same checkpoint.
        const expiresAt = new Date(Date.now() + cfg.human_task_timeout_h * 3_600_000);
        outcome = "login_required";
        const task = await deps.db.transaction().execute(async (tx) => {
          await patchCheckpoint(tx, ql.id, { profile_id: lease.id, handling_attempts: 0, deadline: expiresAt.toISOString() });
          const opened = await openProfileTask(tx, { profileId: lease.id, runId: run.id, queryLogIds: [ql.id], kind: issue.code === "CAPTCHA" ? "captcha" : "login_1688", reason: `${issue.detail}. URL đang chờ: ${url}`, expiresAt });
          await finishQueryAttempt(tx, ql.id, { status: "waiting_human", attempt: "waiting_human", reasonCode: issue.code, reasonDetail: `${issue.detail}. Mở Việc chờ người, nhận việc #${opened.id}, xử lý trong trình duyệt rồi bấm Đã xong để tiếp tục URL ${url}.`, resultCount: state.result_count, startedAt });
          await addJob(tx, TASKS.runProgress, { runId: run.id }, { jobKey: `progress:${run.id}`, jobKeyMode: "preserve_run_at" });
          return opened;
        });
        helpers.logger.info(`1688 query ${ql.id}: waiting for a person at ${url} (${issue.code})`);
        if (task.opened) await notifyTaskOpened(deps, config.notify, task, helpers.logger);
        return;
      }
      outcome = "url_skipped";
      // A later search page must not strand candidates already collected on earlier pages.
      if (!state.searched && state.urls.length) {
        await patchCheckpoint(deps.db, ql.id, { searched: true, handling_attempts: 0, company_search_error: issue.detail });
        await finish("scheduled", `Dừng phân trang tại trang ${state.search_page}: ${issue.detail}. Tiếp tục ${state.urls.length} ứng viên đã lưu.`, issue.code, state.result_count);
        await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, delayS);
        return;
      }
      const finalIssue = { ...issue, detail: `Không đọc được trang sau ${attempts} lần xử lý hoặc browser-host báo lỗi không thể tiếp tục tự động: ${issue.detail}. Kết thúc URL do lỗi kỹ thuật; không có tác vụ chờ người được tạo.` };
      await skipUrl(deps, ql, { ...state, profile_id: lease.id, deadline }, { url, hitId, profileId: lease.id, issue: finalIssue, page, startedAt, delayS });
      helpers.logger.warn(`1688 query ${ql.id}: skipped ${url} (${issue.code}): ${issue.detail}`);
    };
    try {
      await startProfile({ db: deps.db, secrets: deps.secrets }, lease.id);
      const client = await hostClient(deps.db, deps.secrets, lease.hostId);
      data = await client.read1688(lease.id, { url, ...cfg.detect,
        ...(!state.searched && cfg.company_search.enabled ? { company_search: { keyword: ql.queryText, page: state.search_page, identity } } : {}) });
      pages = 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return await handoff({ code: /timeout|timed.out|quá thời gian/i.test(message) ? "TIMEOUT" : "PROVIDER_ERROR", detail: `Không đọc được URL qua browser-host: ${message.slice(0, 500)}` });
    }
    if ((await getRun(deps.db, run.id))?.status === "cancelled") return finish("skipped", "Lần chạy đã hủy", "CANCELLED");
    if (data.search_diagnostics) {
      await patchCheckpoint(deps.db, ql.id, { search_diagnostics: data.search_diagnostics });
      helpers.logger.info(`1688 query ${ql.id}: ${JSON.stringify(data.search_diagnostics)}`);
    }
    const issue = page1688Issue(data);
    if (issue) return await handoff(issue, data);
    if (!state.searched && cfg.company_search.enabled && !data.company_search) {
      return handoff({ code: "COMPANY_ADAPTER_UNAVAILABLE", detail: "Browser-host chưa trả dữ liệu company search; cập nhật/rebuild browser-host cùng worker hoặc tắt company_search.enabled để dùng DOM." });
    }
    const failMatch = async (detail: string) => {
      outcome = "url_skipped";
      if (!state.searched && state.urls.length) {
        await patchCheckpoint(deps.db, ql.id, { searched: true, handling_attempts: 0, company_search_error: detail });
        await finish("scheduled", `Dữ liệu phân trang không khớp: ${detail}. Tiếp tục các ứng viên đã lưu.`, "CONTENT_MISMATCH", state.result_count);
        await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, Math.max(jitter(deps, cfg.delay_s), jitter(deps, lease.limits.delay_s)));
        return;
      }
      await skipUrl(deps, ql, { ...state, profile_id: lease.id, deadline }, { url, hitId, profileId: lease.id,
        issue: { code: "CONTENT_MISMATCH", detail }, page: data, startedAt, delayS: Math.max(jitter(deps, cfg.delay_s), jitter(deps, lease.limits.delay_s)) });
    };
    if ((data.requested_url && data.requested_url !== url) || !same1688Target(url, data.final_url, identity)
      || (data.company_search && (data.company_search.keyword !== ql.queryText || data.company_search.page !== state.search_page))) {
      return failMatch(`Trang trả về không đúng URL/từ khóa/shop đang xử lý. Yêu cầu: ${url}; thực tế: ${data.final_url}`);
    }
    const match = (text: string) => matches1688Content(text, ql.queryText, config.keywords, run.brandKeys, run.extraKeywords, "candidate");
    const proof = state.proofs[url];
    const inherited = !!proof && shop1688(url) && proof.shop_origin === new URL(url).origin;
    const pageMatches = match(matchedPageText(data));
    if (state.searched && !pageMatches && !inherited) return failMatch(`Không có bằng chứng nội dung phù hợp với truy vấn “${ql.queryText}” trên trang hoặc từ đúng thẻ kết quả/sản phẩm dẫn tới shop này.`);
    const product = new URL(url).hostname === "detail.1688.com";
    const sellers = product ? sellerLinks(data).filter(link => shop1688(link.url)) : [];
    if (product && !sellers.length) return failMatch("Sản phẩm phù hợp nhưng không xác định duy nhất được shop bán sản phẩm; không lấy shop từ mục gợi ý.");
    await storePage(deps, run, ql, data, hitId, config, !state.searched, sellers[0] ? new URL(sellers[0].url).origin : undefined);
    const maxShops = Math.min(cfg.max_shops_per_query, lease.limits.max_shops_per_query);
    const next: State = { ...state, handling_attempts: 0, profile_id: lease.id, searched: true, index: state.searched ? state.index + 1 : 0, urls: [...state.urls], proofs: { ...state.proofs }, deadline };
    const known = new Set(next.urls);
    const searchSeen = new Set(state.search_seen);
    let freshSearchLinks = 0;
    // Product → seller homepage; homepage → About/店铺简介, using the live DOM links.
    for (const link of product ? sellers : data.links) {
      if (link.role === "other") continue;
      const context = `${link.context ?? ""} ${link.text}`.trim();
      let candidate = candidate1688(link.url);
      if (!state.searched && candidate && !searchSeen.has(candidate)) {
        searchSeen.add(candidate); freshSearchLinks++;
      }
      if (!state.searched && !match(context)) continue;
      if (state.searched && shop1688(url)) {
        const u = new URL(link.url, url);
        if (u.hostname === new URL(url).hostname && /关于|简介|档案|联系|公司介绍/.test(link.text)) { u.search = ""; u.hash = ""; candidate = u.toString(); }
        else continue;
      }
      if (candidate && known.has(candidate) && !state.searched && next.proofs[candidate]?.brand_status !== "confirmed"
        && matches1688Content(context, ql.queryText, config.keywords, run.brandKeys, run.extraKeywords)) {
        next.proofs[candidate] = { ...next.proofs[candidate]!, brand_status: "confirmed", matched_text: context.replaceAll("\0", "").toWellFormed().slice(0, 800) };
        if (shop1688(candidate)) {
          const hit = await upsertHit(deps.db, run.id, { source: "alibaba1688", url: candidate, urlSha256: urlSha256(candidate), title: link.text, snippet: context.slice(0, 1000) }, ql.id);
          await save1688Candidate(deps, run, hit.id, candidate, data.final_url, context, config.keywords, ql.queryText);
        }
      }
      if (!candidate || known.has(candidate) || next.urls.length >= (state.apify_enrichment ? 3 : maxShops * 3)) continue;
      if (!state.searched && next.urls.length >= maxShops) continue;
      known.add(candidate); next.urls.push(candidate);
      const shopOrigin = shop1688(candidate) ? new URL(candidate).origin : undefined;
      const brandStatus = matches1688Content(context, ql.queryText, config.keywords, run.brandKeys, run.extraKeywords) ? "confirmed" as const : "unverified" as const;
      next.proofs[candidate] = { brand_status: brandStatus, parent_url: data.final_url, matched_text: context.replaceAll("\0", "").toWellFormed().slice(0, 800), ...(shopOrigin && { shop_origin: shopOrigin }) };
      const savedHit = await upsertHit(deps.db, run.id, { source: "alibaba1688", url: candidate, urlSha256: urlSha256(candidate), title: link.text, snippet: context.slice(0, 1000) }, ql.id);
      if (!state.searched && shopOrigin) await save1688Candidate(deps, run, savedHit.id, candidate, data.final_url, context, config.keywords, ql.queryText);
    }
    if (!state.searched && data.company_search) {
      next.search_seen = [...searchSeen];
      const meta = data.company_search;
      const more = meta.supplier_count > 0 && freshSearchLinks > 0 && next.urls.length < maxShops
        && state.search_page < cfg.company_search.max_pages
        && (meta.page_count === null || state.search_page < meta.page_count);
      if (more) { next.searched = false; next.search_page = state.search_page + 1; }
      await patchCheckpoint(deps.db, ql.id, next);
      const stopReason = next.urls.length >= maxShops ? "Đạt hạn mức ứng viên."
        : meta.supplier_count === 0 ? "Nguồn xác nhận trang không có kết quả."
        : meta.page_count !== null && state.search_page >= meta.page_count ? "Đã hết trang của nguồn."
        : state.search_page >= cfg.company_search.max_pages ? "Đạt giới hạn trang đã cấu hình."
        : "Trang không cung cấp thêm URL mới.";
      const detail = `Company search trang ${state.search_page} (${meta.method === "dom" ? "đọc thẻ trên trang" : "dữ liệu mạng"}): ${meta.supplier_count} công ty, đã lưu ${next.urls.length} URL phù hợp. ${more ? "Tiếp tục trang kế tiếp." : stopReason + " Xử lý các shop đã lưu."}${data.search_diagnostics ? ` Chẩn đoán: ${JSON.stringify(data.search_diagnostics)}` : ""}`;
      await finish(next.urls.length || more ? "scheduled" : "ok", detail, undefined, next.result_count);
      if (next.urls.length || more) await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, Math.max(jitter(deps, cfg.delay_s), jitter(deps, lease.limits.delay_s)));
      return;
    }
    if (state.searched && shop1688(url)) {
      const shop = new URL(url).origin + "/";
      next.collected_shops = [...new Set([...state.collected_shops, shop])];
    }
    next.result_count = next.collected_shops.length;
    await patchCheckpoint(deps.db, ql.id, next);
    if (next.index >= next.urls.length) return finish(next.company_search_error || (next.result_count === 0 && next.url_skips.length) ? "error" : "ok", next.company_search_error ?? (next.result_count === 0 ? `Không tìm thấy shop phù hợp với truy vấn “${ql.queryText}”. Các liên kết menu/gợi ý hoặc không khớp nội dung đã được loại.` : next.url_skips.length ? `Đã bỏ qua ${next.url_skips.length} URL; xem danh sách URL đã bỏ qua.` : undefined), next.company_search_error ? "COMPANY_SEARCH_PARTIAL" : undefined, next.result_count);
    await finish("scheduled", "Đã lưu ứng viên, đang đọc shop qua browser-host", undefined, next.result_count);
    await reschedule(deps.db, TASKS.discover1688, { queryLogId: ql.id }, Math.max(jitter(deps, cfg.delay_s), jitter(deps, lease.limits.delay_s)));
  } finally {
    await release();
  }
}

export function discover1688(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { queryLogId } = payloadSchema.parse(raw);
    const ql = await getQueryLog(deps.db, queryLogId);
    if (!ql || TERMINAL.has(ql.status) || ql.status === "waiting_human") return;
    try { await step(deps, ql, helpers); }
    catch (error) {
      if (helpers.job.attempts < helpers.job.max_attempts) throw error;
      await finishQueryAttempt(deps.db, ql.id, { status: "error", attempt: "error", reasonCode: "PROVIDER_ERROR", reasonDetail: (error as Error).message.slice(0, 500), startedAt: new Date() });
      const state = stateSchema.safeParse(ql.checkpoint ?? {});
      if (state.success) for (const url of state.data.urls.slice(state.data.index)) {
        const hit = await upsertHit(deps.db, ql.runId, { source: "alibaba1688", url, urlSha256: urlSha256(url) }, ql.id);
        if ((await getHit(deps.db, hit.id))?.fetchStatus === "pending") await setHitStatus(deps.db, hit.id, "error");
      }
      helpers.logger.warn(`1688 query ${ql.id} failed: ${(error as Error).message}`);
    }
    const after = await getQueryLog(deps.db, ql.id);
    if (after && TERMINAL.has(after.status)) {
      await sql`UPDATE raw_hit h SET fetch_status = 'error'
        WHERE h.run_id = ${ql.runId} AND h.source = 'alibaba1688' AND h.fetch_status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM raw_hit_query x JOIN query_log q ON q.id = x.query_log_id
            WHERE x.raw_hit_id = h.id AND q.status IN ('pending', 'running', 'scheduled', 'waiting_human'))`.execute(deps.db);
    }
    await requestRecompute(deps.db, ql.runId);
  };
}
