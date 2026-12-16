/** Worker process settings from the environment (see `.env.example`). */
import { fileURLToPath } from "node:url";

import { z } from "zod";

const list = z
  .string()
  .default("")
  .transform((value) => value.split(",").map((item) => item.trim()).filter(Boolean));

const settingsSchema = z.object({
  DATABASE_URL: z.url().default("postgresql://sourcinghub:sourcinghub@localhost:56432/sourcinghub"),
  DB_SCHEMA: z.string().default("sourcing"),
  /** This node's egress name: it runs `fetch@<EGRESS>` jobs only for its own egress. */
  EGRESS: z.string().regex(/^[a-z0-9_-]+$/).default("sg"),
  /** `all` (default) or `fetch` for egress-only nodes (SAD 03 §3.3). */
  WORKER_ROLE: z.enum(["all", "fetch"]).default("all"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(256).default(8),
  SPOOL_DIR: z.string().default("./data/spool"),
  CONFIG_DEFAULTS_DIR: z.string().default(fileURLToPath(new URL("../../../config/defaults/", import.meta.url))),
  /** Playwright `run-server` endpoint of the browser pool; screenshots are skipped when unset. */
  BROWSER_WS_ENDPOINT: z.string().optional(),
  /** Interface and host name of the screenshot egress proxy as seen from the browser pool. */
  RENDER_PROXY_BIND: z.string().default("127.0.0.1"),
  RENDER_PROXY_HOST: z.string().optional(),
  EGRESS_PUBLIC_IPS: list,
  WEBHOOK_INTERNAL_HOSTS: list,
  PUBLIC_BASE_URL: z.url().default("http://localhost:5180"),
});

export type WorkerSettings = z.infer<typeof settingsSchema>;

export function loadWorkerSettings(env: NodeJS.ProcessEnv = process.env): WorkerSettings {
  const result = settingsSchema.safeParse(env);
  if (!result.success) throw new Error(`Invalid worker settings: ${z.prettifyError(result.error)}`);
  return result.data;
}
