import { createDb, createPool, readDefaultConfigs, seedConfigVersions } from "@sourcinghub/db";
import { assertPublicProxy, checkProxy, createBlobStore, createFetcher, SecretBox, SecretStore } from "@sourcinghub/infra";
import { DataForSeoClient } from "@sourcinghub/sources";
import type { FastifyRequest } from "fastify";
import { runMigrations } from "graphile-worker";

import { buildApp } from "./app.ts";
import { authParts, type AppContext } from "./context.ts";
import { EventHub } from "./events/hub.ts";
import { loadSettings } from "./settings.ts";

const SHUTDOWN_TIMEOUT_MS = 10_000;
const settings = loadSettings();
const pool = createPool({
  databaseUrl: settings.DATABASE_URL,
  schema: settings.DB_SCHEMA,
  max: 12,
  statementTimeoutMs: 30_000,
  onError: (error) => process.stderr.write(`pg pool error: ${error.message}\n`),
});
const db = createDb(pool);

// Same bootstrap as the worker: the job queue schema and the default config versions exist even
// when the API starts first.
await runMigrations({ pgPool: pool });
await seedConfigVersions(db, readDefaultConfigs(settings.CONFIG_DEFAULTS_DIR));

const secretBox = settings.SECRETS_KEK ? SecretBox.fromEnv(process.env) : null;
const events = new EventHub(pool, db, (message) => process.stderr.write(`${message}\n`));
const context: AppContext = {
  settings,
  pool,
  db,
  blob: createBlobStore(),
  secrets: secretBox ? new SecretStore(db, secretBox) : null,
  secretBox,
  events,
  checkDataForSeo: (login, password) => new DataForSeoClient({ login, password, timeoutMs: 15_000 }).userData(),
  checkProxy: async (proxy) => {
    await assertPublicProxy(proxy);
    const fetcher = createFetcher({ timeoutMs: 20_000, proxy });
    try {
      return await checkProxy(fetcher);
    } finally {
      await fetcher.close();
    }
  },
  ...authParts(settings),
};

const app = await buildApp({
  context,
  fastify: {
    logger: {
      level: settings.LOG_LEVEL,
      redact: { paths: ["req.headers.authorization", "req.headers.cookie", "req.body.api_key", "req.body.password", "api_key", "password", "secret"], censor: "[REDACTED]" },
      // Query strings carry SSE tickets and evidence tokens: never log them.
      serializers: {
        req: (request: FastifyRequest) => ({ method: request.method, url: request.url.split("?", 1)[0], remoteAddress: request.ip }),
      },
    },
    trustProxy: settings.TRUST_PROXY.split(",").map((item) => item.trim()).filter(Boolean),
  },
});

function shutdown(signal: NodeJS.Signals): void {
  app.log.info({ signal }, "Shutting down");
  // Long-lived SSE connections may keep close() pending; do not wait forever.
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
  Promise.all([app.close(), events.close()])
    .then(() => db.destroy())
    .then(
      () => process.exit(0),
      (error: unknown) => {
        app.log.error({ err: error }, "Shutdown failed");
        process.exit(1);
      },
    );
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

await events.start();
if (!context.secrets) app.log.warn("SECRETS_KEK is not set: provider keys cannot be stored or read");
await app.listen({ host: settings.HOST, port: settings.PORT });
