/** `run quality` / `run funnel <id>`: is the latest snapshot ready to send, and if not, why. */
import { isLeadScoring, qualityGate } from "@sourcinghub/core";
import { getRun, loadSnapshotExport, resolveSnapshot, type Db } from "@sourcinghub/db";
import { CRITERIA_LABELS, gateSuppliersOf, shortlistFunnel } from "@sourcinghub/export";

import { activeSerpFilter } from "../active-config.ts";
import { RunConfigCache } from "../run-config.ts";
import { out, UsageError } from "./common.ts";

const VERDICT: Readonly<Record<string, string>> = { pass: "ĐẠT", warn: "CẦN XEM LẠI", block: "CHƯA ĐẠT — không gửi khách" };

/** Prints the gate and returns 0 when it passes, 1 on a warning, 2 when sending is blocked. */
export async function runQuality(db: Db, runId: number): Promise<number> {
  const run = await getRun(db, runId);
  if (!run) throw new UsageError(`Không có run #${runId}`);
  const snapshot = await resolveSnapshot(db, runId, "latest");
  if (!snapshot) throw new UsageError(`Run #${runId} chưa có snapshot`);
  const gate = qualityGate(gateSuppliersOf((await loadSnapshotExport(db, snapshot.id)).suppliers), await activeSerpFilter(db));
  out(`Run #${runId}, snapshot #${snapshot.seq}: ${VERDICT[gate.verdict]}`);
  out(`  Longlist liên quan: ${Math.round(gate.relevantShare * 100)}% (${gate.relevant}/${gate.longlist})`);
  out(`  Shortlist trong khu vực: ${gate.shortlistInArea}`);
  out(`  Dòng rác: ${gate.junk.length}${gate.junk.length ? ` — ${gate.junk.slice(0, 10).map((j) => `${j.name} (${j.reason})`).join(", ")}` : ""}`);
  for (const reason of gate.reasons) out(`  • ${reason}`);
  return gate.verdict === "pass" ? 0 : gate.verdict === "warn" ? 1 : 2;
}

const criterionName = (key: string) => CRITERIA_LABELS[key] ?? key;

/** Prints the Shortlist funnel of the latest snapshot, the criteria that cost most points and near misses. */
export async function runFunnel(db: Db, runId: number): Promise<void> {
  const run = await getRun(db, runId);
  if (!run) throw new UsageError(`Không có run #${runId}`);
  const snapshot = await resolveSnapshot(db, runId, "latest");
  if (!snapshot) throw new UsageError(`Run #${runId} chưa có snapshot`);
  const config = await new RunConfigCache(db).get(run);
  const { scoring } = config;
  const suppliers = (await loadSnapshotExport(db, snapshot.id)).suppliers;
  const funnel = isLeadScoring(scoring)
    ? shortlistFunnel(suppliers, scoring.groups.high_potential, scoring.groups.d_types)
    : shortlistFunnel(suppliers, scoring.shortlist.min_score);
  out(`Run #${runId}, snapshot #${snapshot.seq}`);
  for (const stage of funnel.stages) out(`  ${String(stage.count).padStart(5)}  ${stage.label}`);
  out("Điểm theo tiêu chí (nhà cung cấp không có cờ nghiêm trọng, thiếu nhiều nhất trước):");
  for (const c of funnel.criteria) {
    out(`  ${criterionName(c.criterion).padEnd(24)} ${c.averagePoints.toFixed(1).padStart(5)}/${c.weight}  ${Math.round(c.zeroShare * 100)}% được 0 điểm`);
  }
  if (funnel.nearMisses.length > 0) out("Gần đạt (dưới điểm tối thiểu):");
  for (const miss of funnel.nearMisses) out(`  ${miss.score.toFixed(1).padStart(5)}  ${miss.name} — thiếu: ${miss.missing.map(criterionName).join(", ")}`);
}
