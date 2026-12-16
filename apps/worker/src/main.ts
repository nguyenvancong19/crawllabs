/** Worker process: seed default configs, then run graphile-worker with this node's task list. */
import { createDb, createPool, seedConfigVersions } from "@sourcinghub/db";
import { createBlobStore, crawlerAddressPolicy } from "@sourcinghub/infra";
import { run } from "graphile-worker";

import { productionDeps } from "./deps.ts";
import { createPlaywrightRenderer } from "./render/renderer.ts";
import { readDefaultConfigs } from "./run-config.ts";
import { loadWorkerSettings } from "./settings.ts";
import { cronItems, taskList } from "./tasks/index.ts";

const settings = loadWorkerSettings();
const log = (message: string) => process.stdout.write(`${new Date().toISOString()} ${message}\n`);

const pool = createPool({
  databaseUrl: settings.DATABASE_URL,
  schema: settings.DB_SCHEMA,
  max: settings.WORKER_CONCURRENCY + 4,
  statementTimeoutMs: 120_000,
  onError: (error) => log(`pg pool error: ${error.message}`),
});
const db = createDb(pool);

if (settings.WORKER_ROLE === "all") {
  const seeded = await seedConfigVersions(db, readDefaultConfigs(settings.CONFIG_DEFAULTS_DIR));
  if (seeded.length > 0) log(`seeded default config versions: ${seeded.join(", ")}`);
}

const renderer = settings.BROWSER_WS_ENDPOINT
  ? createPlaywrightRenderer({
      wsEndpoint: settings.BROWSER_WS_ENDPOINT,
      allowAddress: crawlerAddressPolicy(settings.EGRESS_PUBLIC_IPS),
      // The pool container reaches this worker's egress proxy over the internal network.
      proxyBindHost: settings.RENDER_PROXY_BIND,
      ...(settings.RENDER_PROXY_HOST && { proxyAdvertisedHost: settings.RENDER_PROXY_HOST }),
    })
  : null;
const deps = productionDeps({
  db,
  blob: createBlobStore(),
  spoolDir: settings.SPOOL_DIR,
  egress: settings.EGRESS,
  egressPublicIps: settings.EGRESS_PUBLIC_IPS,
  renderer,
  publicBaseUrl: settings.PUBLIC_BASE_URL,
  webhookInternalHosts: settings.WEBHOOK_INTERNAL_HOSTS,
  env: process.env,
});

const runner = await run({
  pgPool: pool,
  concurrency: settings.WORKER_CONCURRENCY,
  taskList: taskList(deps, settings.WORKER_ROLE),
  parsedCronItems: cronItems(settings.WORKER_ROLE),
});
log(`worker started (role=${settings.WORKER_ROLE}, egress=${settings.EGRESS}, concurrency=${settings.WORKER_CONCURRENCY})`);

await runner.promise.finally(async () => {
  await renderer?.close();
  await deps.fetcher.close();
  await db.destroy();
});
