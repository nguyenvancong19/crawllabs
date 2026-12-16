/** Card evidence is saved before visiting the shop. It never marks the hit fetched or calls LLM. */
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { type KeywordsConfig } from "@sourcinghub/core";
import { addJob, insertClaims, recordEvidence, type RunRecord } from "@sourcinghub/db";
import { evidenceKey, spoolEvidence } from "@sourcinghub/infra";
import type { WorkerDeps } from "../deps.ts";
import { matches1688Content } from "./alibaba1688-trace.ts";
import { TASKS } from "./names.ts";
export async function save1688Candidate(deps: WorkerDeps, run: RunRecord, hitId: number, shop: string, parent: string, context: string, cfg: KeywordsConfig, query: string) {
  context = context.replaceAll("\0", "").toWellFormed().slice(0, 8000);
  const escaped = (value: string) => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
  const text = `Ứng viên từ thẻ kết quả 1688; chưa xác minh toàn bộ shop.\n${shop}\n${context}`;
  const html = `<article data-crawllabs-candidate><a href="${escaped(parent)}">Thẻ kết quả gốc</a><p>${escaped(text)}</p></article>`;
  const sha = createHash("sha256").update(html).digest("hex");
  await spoolEvidence(deps.spoolDir, sha, { "page.html.gz": gzipSync(html), "text.txt.gz": gzipSync(text) });
  const now = new Date();
  await deps.db.transaction().execute(async tx => {
    const { evidenceId } = await recordEvidence(tx, { runId: run.id, rawHitId: hitId, parentId: null, sourceType: "1688", url: parent, finalUrl: parent, domain: new URL(parent).hostname, httpStatus: 200, renderMode: "cdp", egress: "browser-host", fetchedAt: now },
      { sha256: sha, contentType: "text/html", charset: "utf-8", byteSize: Buffer.byteLength(html), textChars: text.length, keyRaw: evidenceKey(sha, "page.html.gz"), keyText: evidenceKey(sha, "text.txt.gz") });
    const brands = run.brandKeys.filter(key => matches1688Content(context, query, cfg, [key], run.extraKeywords));
    const common = { sourceType: "1688", sourceGroup: `1688:${new URL(shop).hostname}`, extractedBy: "dom" as const, attrs: { parent_url: parent, candidate_url: shop, stage: "search_card" }, quote: context.slice(0, 1000) };
    await insertClaims(tx, evidenceId, now, [
      { ...common, field: "1688.shop_url", rawValue: shop, normValue: shop },
      { ...common, field: "1688.product_match", rawValue: context.slice(0, 1000), normValue: null },
      ...brands.map(brand => ({ ...common, field: "brands", rawValue: brand, normValue: brand })),
    ]);
    await addJob(tx, TASKS.upload, { sha256: sha }, { jobKey: `upload:${sha}:1688`, maxAttempts: 25 });
  });
}
