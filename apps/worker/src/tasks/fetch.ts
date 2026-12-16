/**
 * W2 fetch for one raw hit (SAD 04 §4.3, 05 §5.2–5.4, plan §5.2). Order of checks: run cancelled →
 * Baidu link resolution (becomes a new hit) → excluded domain → circuit + per-domain rate → robots.txt
 * → SSRF-guarded fetch → verdict. Every page that answered (also blocked/CAPTCHA pages) is kept as
 * evidence; OK pages also yield rule claims, sub-pages, a screenshot request and an extract request.
 */
import {
  b2bShopGroup,
  b2bShopId,
  bucketOf,
  normalizeUrl,
  relevanceTermsFor,
  siteOf,
  urlSha256,
  type CircuitPolicy,
  type WebsiteConfig,
} from "@sourcinghub/core";
import {
  addJob,
  checkCircuit,
  countDomainEvidence,
  enqueueExtract,
  getHit,
  getRun,
  insertClaims,
  recordEvidence,
  recordOutcome,
  secondsFromNow,
  setHitStatus,
  upsertHit,
  type FetchStatus,
  type HitRecord,
  type RunRecord,
} from "@sourcinghub/db";
import { classifyFetchError, evidenceKey, FetchError, spoolEvidence, type FetchedPage, type Fetcher, type RobotsCache } from "@sourcinghub/infra";
import { analyzePage, isBaiduLink, resolveBaiduLink, type AnalyzedPage } from "@sourcinghub/sources";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";

import type { WorkerDeps } from "../deps.ts";
import { gate, jitter, reschedule } from "../guard.ts";
import { requestRecompute, sourceGroupOf } from "../pipeline.ts";
import type { RunConfig } from "../run-config.ts";
import { fetchTask, TASKS } from "./names.ts";

export const fetchPayload = z.object({
  rawHitId: z.int().positive(),
  /** Set for sub-pages (联系我们…): links the evidence to the site's entry page. */
  parentEvidenceId: z.int().positive().nullish(),
  /** robots.txt could not be read: how many times this hit already waited for it. */
  robotsWaits: z.int().min(0).default(0),
  /** How many times the site asked us to come back later (Retry-After); bounded by retry.max_attempts. */
  retryAfters: z.int().min(0).default(0),
  /** The direct fetch timed out or was refused: try once more through the approved proxy. */
  viaProxy: z.boolean().default(false),
});
type FetchPayload = z.infer<typeof fetchPayload>;

/** Sites reached only through browser profiles, never by the plain HTTP fetcher. */
export const BROWSER_ONLY_SITES: ReadonlySet<string> = new Set(["1688.com", "taobao.com", "tmall.com", "alibaba.com", "alipay.com", "aliexpress.com"]);

const ROBOTS_RETRY_S = 600;
const MAX_ROBOTS_WAITS = 3;
const EXTRACT_DEBOUNCE_S = 20;

/** Text-matching risk rules that can be evaluated on a page right away (e.g. COUNTERFEIT_KW). */
function riskKeywordPatterns(config: RunConfig): string[] {
  return config.risk.rules.flatMap((rule) => {
    const pattern = rule.when.any_claim_or_text_matches ?? rule.when.text_matches;
    return typeof pattern === "string" ? [pattern] : [];
  });
}

function circuitPolicy(cfg: WebsiteConfig): CircuitPolicy {
  return { failureThreshold: cfg.circuit.failure_threshold, cooldownS: cfg.circuit.cooldown_s, maxCooldownS: 7_200 };
}

function jobSpec(cfg: WebsiteConfig, site: string) {
  return { queueName: `dom:${site}`, maxAttempts: cfg.retry.max_attempts };
}

/** How a page is fetched: directly, or through the approved proxy with its own circuit and pacing. */
interface Route {
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
  /** Circuit and rate key: `dom:<site>` or `dom:<site>@proxy`. */
  readonly key: string;
  readonly egress: string;
  readonly proxied: boolean;
}

/**
 * Direct unless `website.proxy` names an approved proxy and the page needs it: always, after a
 * direct timeout/refusal (`viaProxy`), or while the domain's direct circuit is open (site blocks us).
 */
async function routeFor(deps: WorkerDeps, cfg: WebsiteConfig, site: string, payload: FetchPayload, policy: CircuitPolicy): Promise<Route> {
  const direct: Route = { fetcher: deps.fetcher, robots: deps.robots, key: `dom:${site}`, egress: deps.egress, proxied: false };
  const { label, use } = cfg.proxy;
  if (!label || !deps.proxyRoute) return direct;
  const needed = use === "always" || payload.viaProxy || !(await checkCircuit(deps.db, direct.key, policy)).allowed;
  if (!needed) return direct;
  const proxy = await deps.proxyRoute(label);
  return proxy ? { ...proxy, key: `dom:${site}@proxy`, egress: `proxy:${label}`, proxied: true } : direct;
}

/** Baidu `/link?url=` → a new hit for the real target (rate-limited under its own domain). */
async function resolveLink(deps: WorkerDeps, hit: HitRecord, cfg: WebsiteConfig, policy: CircuitPolicy, route: Route): Promise<FetchStatus> {
  const circuitKey = route.key;
  const resolution = await resolveBaiduLink(hit.url, route.fetcher).catch(() => ({ kind: "unresolved", status: 0 }) as const);
  if (resolution.kind !== "target") {
    await recordOutcome(deps.db, circuitKey, { ok: false, reason: resolution.kind === "blocked" ? "CAPTCHA" : "HTTP_4XX" }, policy);
    return resolution.kind === "blocked" ? "blocked" : "error";
  }
  await recordOutcome(deps.db, circuitKey, { ok: true }, policy);
  const url = normalizeUrl(resolution.url, cfg.strip_query_params.length > 0 ? cfg.strip_query_params : undefined);
  const site = siteOf(url);
  if (cfg.exclude_domains.includes(site)) return "skipped";
  await deps.db.transaction().execute(async (tx) => {
    const resolved = await upsertHit(tx, hit.runId, { source: hit.source, url, urlSha256: urlSha256(url) }, null);
    // Carry the query links over so the discovery log still knows which query found this site.
    await tx
      .insertInto("raw_hit_query")
      .columns(["raw_hit_id", "query_log_id", "rank"])
      .expression((eb) =>
        eb.selectFrom("raw_hit_query").select([eb.val(String(resolved.id)).as("raw_hit_id"), "query_log_id", "rank"]).where("raw_hit_id", "=", String(hit.id)),
      )
      .onConflict((oc) => oc.columns(["raw_hit_id", "query_log_id"]).doNothing())
      .execute();
    if (resolved.created) await addJob(tx, fetchTask(cfg.egress), { rawHitId: resolved.id }, { jobKey: `fetch:${resolved.id}`, ...jobSpec(cfg, site) });
  });
  return "skipped";
}


async function storePage(
  deps: WorkerDeps,
  run: RunRecord,
  hit: HitRecord,
  payload: FetchPayload,
  fetched: FetchedPage,
  page: AnalyzedPage,
  config: RunConfig,
  egress: string,
): Promise<void> {
  const cfg = config.sources.website;
  // Every 爱采购 shop is its own origin; they all share the baidu.com domain.
  const shopId = b2bShopId(fetched.finalUrl) ?? b2bShopId(hit.url);
  const directory = shopId !== null || cfg.directory_domains.includes(page.domain);
  const sourceType = directory ? "directory" : "website";
  const group = shopId ? b2bShopGroup(shopId) : await sourceGroupOf(deps.db, run.id, { sourceType, domain: page.domain, simhash: page.simhash });
  const ok = page.verdict.kind === "ok";
  await spoolEvidence(deps.spoolDir, page.sha256, page.files);

  await deps.db.transaction().execute(async (tx) => {
    const fetchedAt = new Date();
    const { evidenceId, newBlob } = await recordEvidence(
      tx,
      {
        runId: run.id,
        rawHitId: hit.id,
        parentId: payload.parentEvidenceId ?? null,
        sourceType,
        url: hit.url,
        finalUrl: fetched.finalUrl,
        domain: page.domain,
        httpStatus: fetched.status,
        renderMode: "http",
        egress,
        fetchedAt,
      },
      {
        sha256: page.sha256,
        contentType: "text/html",
        charset: page.charset,
        byteSize: fetched.body.length,
        textChars: page.text.length,
        keyRaw: evidenceKey(page.sha256, "page.html.gz"),
        keyText: evidenceKey(page.sha256, "text.txt.gz"),
        simhash: page.simhash,
      },
    );
    await addJob(tx, TASKS.upload, { sha256: page.sha256 }, { jobKey: `upload:${page.sha256}`, maxAttempts: 25 });
    await setHitStatus(tx, hit.id, ok ? "fetched" : "blocked");
    if (!ok) return;

    await insertClaims(
      tx,
      evidenceId,
      fetchedAt,
      page.claims.map((c) => ({ ...c, sourceType, sourceGroup: group, extractedBy: "rules" as const })),
    );
    // A news page, job ad or brand site is evidence only: nothing to extract, no screenshot.
    if (!page.kind) {
      await enqueueExtract(tx, run.id, evidenceId);
      await addJob(tx, TASKS.extractFlush, { runId: run.id }, {
        jobKey: `extract:${run.id}`,
        jobKeyMode: "preserve_run_at",
        runAt: secondsFromNow(EXTRACT_DEBOUNCE_S),
        maxAttempts: 5,
      });
    }
    if (newBlob && deps.renderer && page.relevance >= cfg.screenshot.min_relevance) {
      // One serial queue keeps browser memory bounded whatever WORKER_CONCURRENCY is.
      await addJob(tx, TASKS.render, { evidenceId }, { jobKey: `render:${page.sha256}`, queueName: "render", maxAttempts: 3 });
    }
    for (const url of page.subpages) {
      const sub = await upsertHit(tx, run.id, { source: "website", url, urlSha256: urlSha256(url) }, null);
      if (sub.created) {
        await addJob(tx, fetchTask(cfg.egress), { rawHitId: sub.id, parentEvidenceId: evidenceId }, { jobKey: `fetch:${sub.id}`, ...jobSpec(cfg, page.domain) });
      }
    }
    await addJob(tx, TASKS.runProgress, { runId: run.id }, { jobKey: `progress:${run.id}`, jobKeyMode: "preserve_run_at" });
  });
}

export function fetchHit(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const payload = fetchPayload.parse(raw);
    const hit = await getHit(deps.db, payload.rawHitId);
    if (!hit || hit.fetchStatus !== "pending") return;
    try {
      await fetchOne(deps, hit, payload, helpers);
    } catch (error) {
      // The last attempt failed unexpectedly: close the hit so the run can still finish.
      if (helpers.job.attempts < helpers.job.max_attempts) throw error;
      helpers.logger.error(`hit ${hit.id}: giving up: ${(error as Error).message}`);
      await setHitStatus(deps.db, hit.id, "error");
    }
    // Every finished hit may be the last one the run was waiting for.
    if ((await getHit(deps.db, hit.id))?.fetchStatus !== "pending") await requestRecompute(deps.db, hit.runId);
  };
}

async function fetchOne(deps: WorkerDeps, hit: HitRecord, payload: FetchPayload, helpers: JobHelpers): Promise<void> {
  const run = await getRun(deps.db, hit.runId);
  if (!run || run.status === "cancelled") return setHitStatus(deps.db, hit.id, "skipped");
  const config = await deps.configs.get(run);
  const cfg = config.sources.website;

  const site = siteOf(hit.url);
  const baiduLink = isBaiduLink(hit.url);
  // 爱采购 shops live on baidu.com (excluded as a search engine) but are supplier profiles.
  if (cfg.exclude_domains.includes(site) && !baiduLink && !b2bShopId(hit.url)) return setHitStatus(deps.db, hit.id, "skipped");
  // Marketplace pages are only ever opened by a logged-in browser profile (ADR 0009/0011): fetching
  // them anonymously from this IP would get it flagged. The hit is kept for the 1688 source (Bước 8).
  if (BROWSER_ONLY_SITES.has(site)) return setHitStatus(deps.db, hit.id, "skipped");

  const task = fetchTask(cfg.egress);
  const policy = circuitPolicy(cfg);
  const route = await routeFor(deps, cfg, site, payload, policy);
  // Baidu link resolution is paced and circuit-broken like any other request to baidu.com.
  const passage = await gate(deps, { key: route.key, policy }, [{ key: route.key, cost: 1, ...bucketOf(cfg.per_domain.rate) }]);
  if (!passage.ok) {
    // Human-like pacing: the next page of this domain waits for its token plus a random delay.
    await reschedule(deps.db, task, payload, passage.waitS + jitter(deps, cfg.per_domain.delay_jitter_s), jobSpec(cfg, site));
    return;
  }
  if (baiduLink) return setHitStatus(deps.db, hit.id, await resolveLink(deps, hit, cfg, policy, route));
  /** A direct failure that the approved proxy may get past: retry this page through it, soon. */
  const tryProxy = async () => {
    if (route.proxied || !cfg.proxy.label || payload.viaProxy || !(await deps.proxyRoute?.(cfg.proxy.label))) return false;
    await reschedule(deps.db, task, { ...payload, viaProxy: true }, 1, jobSpec(cfg, site));
    return true;
  };

  if (cfg.respect_robots) {
    const robots = await route.robots.decide(hit.url);
    if (!robots.allowed) {
      // A site that will not even serve robots.txt to us directly may to the proxy.
      if (robots.reason === "unavailable" && (await tryProxy())) return;
      if (robots.reason === "unavailable" && payload.robotsWaits < MAX_ROBOTS_WAITS) {
        await reschedule(deps.db, task, { ...payload, robotsWaits: payload.robotsWaits + 1 }, ROBOTS_RETRY_S, jobSpec(cfg, site));
        return;
      }
      helpers.logger.info(`hit ${hit.id}: robots.txt disallows ${hit.url}`);
      return setHitStatus(deps.db, hit.id, "skipped");
    }
  }

  const domainPages = await countDomainEvidence(deps.db, run.id, site);
  if (payload.parentEvidenceId && domainPages >= cfg.max_pages_per_domain) return setHitStatus(deps.db, hit.id, "skipped");

  let fetched: FetchedPage;
  try {
    fetched = await route.fetcher.fetch(hit.url);
  } catch (error) {
    if (!(error instanceof FetchError)) throw error;
    const verdict = classifyFetchError(error);
    if (verdict.kind === "retry") {
      await recordOutcome(deps.db, route.key, { ok: false, reason: verdict.reason }, policy);
      if (await tryProxy()) return;
      if (helpers.job.attempts < helpers.job.max_attempts) throw error;
    }
    helpers.logger.info(`hit ${hit.id}: ${error.code} ${error.message}`);
    return setHitStatus(deps.db, hit.id, "error");
  }

  const remaining = cfg.max_pages_per_domain - domainPages - 1;
  const page = analyzePage(fetched, {
    config: cfg,
    terms: relevanceTermsFor(config.keywords, { brandKeys: run.brandKeys, cityKey: run.cityKey, supplierTypes: run.supplierTypes }),
    followSubpages: !payload.parentEvidenceId,
    remainingPages: remaining,
    riskPatterns: riskKeywordPatterns(config),
    keywords: config.keywords,
    candidateIntent: { brandKeys: run.brandKeys, keywords: run.extraKeywords },
  });
  const verdict = page.verdict;
  if (verdict.kind === "retry") {
    await recordOutcome(deps.db, route.key, { ok: false, reason: verdict.reason }, policy);
    if (await tryProxy()) return;
    if (helpers.job.attempts < helpers.job.max_attempts) {
      // A fresh job restarts graphile's attempt counter, so Retry-After waits are counted in the payload.
      if (verdict.retryAfterS && payload.retryAfters < cfg.retry.max_attempts - 1) {
        await reschedule(deps.db, task, { ...payload, retryAfters: payload.retryAfters + 1 }, verdict.retryAfterS, jobSpec(cfg, site));
        return;
      }
      throw new Error(`HTTP ${fetched.status} from ${fetched.finalUrl}`);
    }
    return setHitStatus(deps.db, hit.id, "error");
  }
  if (verdict.kind === "dead") return setHitStatus(deps.db, hit.id, "error");
  // A plain 403 (no CAPTCHA, no login page) is a site refusing our IP: the approved proxy may be
  // served. CAPTCHA and login pages are never retried another way (HĐ 9.4); they stay evidence.
  if (verdict.kind === "blocked" && verdict.reason === "HTTP_4XX" && fetched.status === 403 && (await tryProxy())) {
    await recordOutcome(deps.db, route.key, { ok: false, reason: verdict.reason }, policy);
    return;
  }

  await recordOutcome(deps.db, route.key, verdict.kind === "ok" ? { ok: true } : { ok: false, reason: verdict.reason }, policy);
  try {
    await storePage(deps, run, hit, payload, fetched, page, config, route.egress);
  } catch (error) {
    if (helpers.job.attempts < helpers.job.max_attempts) throw error;
    helpers.logger.error(`hit ${hit.id}: cannot store page: ${(error as Error).message}`);
    return setHitStatus(deps.db, hit.id, "error");
  }
  helpers.logger.info(`hit ${hit.id}: ${verdict.kind}, ${page.claims.length} rule claims, ${page.subpages.length} sub-pages`);
}
