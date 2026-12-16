/** `pnpm --filter @sourcinghub/worker longlist <runId> [out.csv]` — raw longlist of a run as CSV. */
import { writeFileSync } from "node:fs";

import { createDb, createPool, getRun } from "@sourcinghub/db";

import { buildRawLonglist, toCsv } from "../longlist.ts";
import { RunConfigCache } from "../run-config.ts";
import { loadWorkerSettings } from "../settings.ts";

const [runArg, outFile] = process.argv.slice(2);
const runId = Number(runArg);
if (!Number.isInteger(runId) || runId < 1) {
  process.stderr.write("Usage: longlist <runId> [out.csv]\n");
  process.exit(2);
}

const settings = loadWorkerSettings();
const pool = createPool({ databaseUrl: settings.DATABASE_URL, schema: settings.DB_SCHEMA, max: 2, onError: () => undefined });
const db = createDb(pool);
try {
  const run = await getRun(db, runId);
  if (!run) throw new Error(`Run ${runId} not found`);
  const config = await new RunConfigCache(db).get(run);
  const csv = toCsv(await buildRawLonglist(db, runId, config.risk));
  if (outFile) writeFileSync(outFile, csv, "utf8");
  else process.stdout.write(csv);
} finally {
  await db.destroy();
}
