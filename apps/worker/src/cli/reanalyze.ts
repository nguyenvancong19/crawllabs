/**
 * `run reanalyze <id>`: applies the current page-kind check and page-signal rules to the pages a run
 * already stored (no new requests, no cost), adds the missing rule claims and asks for a recompute.
 * Used when the rules improve (PL03 #8: a changed configuration gives a new result without
 * refetching). A page now recognised as news, a job ad or a brand site gets a `page_kind` claim,
 * which makes the recompute ignore everything that page said.
 */
import { gunzipSync } from "node:zlib";

import { classifyPage, htmlToText, pageSignalClaims } from "@sourcinghub/core";
import { extractTargets, getRun, insertClaims, type Db } from "@sourcinghub/db";
import { decodeBody, evidenceKey, type BlobStore } from "@sourcinghub/infra";
import { pageKindClaim } from "@sourcinghub/sources";

import { requestRecompute, sourceGroupOf } from "../pipeline.ts";
import { RunConfigCache } from "../run-config.ts";
import { out, UsageError } from "./common.ts";

const MAX_HTML_BYTES = 8 * 1024 * 1024;

export async function reanalyzeRun(db: Db, blob: BlobStore, runId: number): Promise<void> {
  const run = await getRun(db, runId);
  if (!run) throw new UsageError(`Không có run #${runId}`);
  const config = await new RunConfigCache(db).get(run);
  const { keywords } = config;
  const rows = await db
    .selectFrom("evidence as e")
    .innerJoin("evidence_blob as b", "b.sha256", "e.blob_sha256")
    .select(["e.id", "e.url", "e.final_url", "b.content_type"])
    .where("e.run_id", "=", String(runId))
    .where("b.upload_status", "=", "uploaded")
    .execute();
  const contentTypes = new Map(rows.map((r) => [Number(r.id), r.content_type]));
  const urls = new Map(rows.map((r) => [Number(r.id), r.final_url ?? r.url]));
  let pages = 0;
  let added = 0;
  let gated = 0;
  for (const target of await extractTargets(db, [...contentTypes.keys()])) {
    let html: string;
    try {
      const body = gunzipSync(await blob.get(evidenceKey(target.sha256, "page.html.gz")), { maxOutputLength: MAX_HTML_BYTES });
      html = decodeBody(body, contentTypes.get(target.evidenceId) ?? null).text.replaceAll("\0", "").toWellFormed();
    } catch (error) {
      out(`  ! bằng chứng #${target.evidenceId} (${urls.get(target.evidenceId) ?? "?"}): không đọc được trang (${(error as Error).message})`);
      continue;
    }
    const { title, text } = htmlToText(html);
    const kind = classifyPage({ url: urls.get(target.evidenceId) ?? "", title, html }, config.sources.website.page_kind, keywords);
    const claims = kind ? [pageKindClaim(kind)] : pageSignalClaims(title, text, keywords);
    if (claims.length === 0) continue;
    if (kind) gated++;
    const group = target.sourceGroup ?? (await sourceGroupOf(db, runId, { sourceType: target.sourceType, domain: target.domain, sha256: target.sha256 }));
    added += await insertClaims(
      db,
      target.evidenceId,
      new Date(),
      claims.map((c) => ({ ...c, sourceType: target.sourceType, sourceGroup: group, extractedBy: "rules" as const })),
    );
    pages++;
  }
  await requestRecompute(db, runId, 1);
  out(`Run #${runId}: ${pages} trang có tín hiệu (${gated} trang tin/tuyển dụng/chính hãng), thêm ${added} thông tin mới. Đã yêu cầu tính lại (worker phải đang chạy).`);
}
