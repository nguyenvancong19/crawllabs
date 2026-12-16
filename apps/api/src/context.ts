/** Everything handlers need, built once per process (tests build their own). */
import { activeConfigIds, loadConfigVersions, type ConfigKind, type Db, type UserRecord } from "@sourcinghub/db";
import type { BlobStore, ProxyEndpoint, SecretBox, SecretStore } from "@sourcinghub/infra";
import type pg from "pg";

import { AccessTokens, RateLimiter, TicketStore } from "./auth/tokens.ts";
import type { EventHub } from "./events/hub.ts";
import type { Settings } from "./settings.ts";

export interface AppContext {
  readonly settings: Settings;
  readonly pool: pg.Pool;
  readonly db: Db;
  readonly blob: BlobStore;
  /** Null without SECRETS_KEK: secret endpoints answer 503. */
  readonly secrets: SecretStore | null;
  /** Seals proxy passwords (same KEK as `secrets`); null without SECRETS_KEK. */
  readonly secretBox: SecretBox | null;
  readonly tokens: AccessTokens;
  readonly tickets: TicketStore;
  /** Login attempts per client IP (/64 for IPv6) and per email; refresh calls per client. */
  readonly loginLimiter: RateLimiter;
  readonly emailLimiter: RateLimiter;
  readonly refreshLimiter: RateLimiter;
  readonly events: EventHub;
  /** Free DataForSEO account check (`appendix/user_data`); throws DataForSeoError on a bad account. */
  readonly checkDataForSeo: (login: string, password: string) => Promise<{ balanceUsd: number | null }>;
  /** Fetches a public IP echo through the proxy: exit IP, country, latency (throws when unusable). */
  readonly checkProxy: (proxy: ProxyEndpoint) => Promise<{ exitIp: string; country: string | null; latencyMs: number }>;
}

export function authParts(settings: Settings) {
  return {
    tokens: new AccessTokens(settings.JWT_SECRET, settings.ACCESS_TOKEN_TTL_S),
    tickets: new TicketStore(),
    loginLimiter: new RateLimiter(10, 60_000),
    emailLimiter: new RateLimiter(10, 15 * 60_000),
    refreshLimiter: new RateLimiter(60, 60_000),
  };
}

/** Active body of a config kind (raw JSON; callers parse with the kind's schema). */
export async function activeConfigBody(db: Db, kind: ConfigKind): Promise<Record<string, unknown> | null> {
  const id = (await activeConfigIds(db))[kind];
  if (id === undefined) return null;
  const [version] = await loadConfigVersions(db, [id]);
  return (version?.body as Record<string, unknown> | undefined) ?? null;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the authorize hook on every non-public route. */
    principal?: { readonly user: UserRecord; readonly via: "jwt" | "api_key" | "ticket" };
  }
}
