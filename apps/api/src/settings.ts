/** Process settings from the environment, validated once at startup (see `.env.example`). */
import { fileURLToPath } from "node:url";

import { z } from "zod";

const list = z
  .string()
  .default("")
  .transform((value) => value.split(",").map((item) => item.trim()).filter(Boolean));

/** `KEY=` left empty in .env means "not set". */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

const settingsSchema = z.object({
  DATABASE_URL: z.url().default("postgresql://sourcinghub:sourcinghub@localhost:56432/sourcinghub"),
  DB_SCHEMA: z.string().default("sourcing"),
  PUBLIC_BASE_URL: z.url().default("http://localhost:5180"),
  EVIDENCE_ORIGIN: z.url().default("http://localhost:8100"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8100),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** HS256 key for access tokens (≥ 32 bytes). Required; `scripts/local-test.sh` generates one. */
  JWT_SECRET: z.string().min(32, "JWT_SECRET phải dài ≥ 32 ký tự (xem .env.example)"),
  ACCESS_TOKEN_TTL_S: z.coerce.number().int().min(60).max(3_600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  /** Encrypts provider secrets; secret endpoints answer 503 without it. */
  SECRETS_KEK: optional(z.string()),
  /** HMAC key of `signed` evidence links in Excel exports (shared with the worker). */
  EVIDENCE_LINK_SECRET: optional(z.string().min(32, "EVIDENCE_LINK_SECRET phải dài ≥ 32 ký tự")),
  NODE_ENV: z.string().default("development"),
  /** Proxy addresses whose X-Forwarded-For is trusted (Caddy). Comma-separated IPs/CIDRs. */
  TRUST_PROXY: z.string().default("127.0.0.1,::1"),
  CONFIG_DEFAULTS_DIR: z.string().default(fileURLToPath(new URL("../../../config/defaults/", import.meta.url))),
  WEBHOOK_INTERNAL_HOSTS: list,
});

export type Settings = z.infer<typeof settingsSchema>;

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const result = settingsSchema.safeParse(env);
  if (!result.success) throw new Error(`Invalid settings: ${z.prettifyError(result.error)}`);
  // Refresh cookies are only `Secure` over https: production must not silently run without it.
  if (result.data.NODE_ENV === "production" && !result.data.PUBLIC_BASE_URL.startsWith("https:")) {
    throw new Error("Invalid settings: PUBLIC_BASE_URL phải là https khi NODE_ENV=production");
  }
  return result.data;
}

/** Refresh cookies are `Secure` whenever the UI is served over https. */
export const secureCookies = (settings: Settings) => settings.PUBLIC_BASE_URL.startsWith("https:");
