/**
 * Access tokens (HS256 JWT, short-lived), opaque refresh tokens / API keys / SSE tickets (random,
 * stored hashed) and argon2id passwords (SAD 08 §8.2).
 */
import { createHash, randomBytes } from "node:crypto";

import { hash, verify } from "@node-rs/argon2";
import type { Role, UserRecord } from "@sourcinghub/db";
import { jwtVerify, SignJWT } from "jose";

const ISSUER = "sourcinghub-api";
const AUDIENCE = "sourcinghub-web";

export const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
export const opaqueToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export const hashPassword = (password: string) => hash(password);

/** Constant-time on mismatch; a missing hash still runs a verify so timing does not reveal users. */
const DUMMY_HASH = await hash(opaqueToken());
export async function checkPassword(passwordHash: string | null, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash ?? DUMMY_HASH, password);
  } catch {
    return false;
  }
}

export interface AccessClaims {
  readonly userId: number;
  readonly role: Role;
}

export class AccessTokens {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    readonly ttlS: number,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  sign(user: UserRecord): Promise<string> {
    return new SignJWT({ role: user.role })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(String(user.id))
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.ttlS}s`)
      .sign(this.key);
  }

  async verify(token: string): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"] });
      const userId = Number(payload.sub);
      return Number.isInteger(userId) && userId > 0 ? { userId, role: payload.role as Role } : null;
    } catch {
      return null;
    }
  }
}

/**
 * One-use SSE tickets (60 s): `EventSource` cannot send headers, so the browser trades its bearer
 * token for a ticket in the query string. Kept in memory: one API instance serves the UI.
 */
export class TicketStore {
  private readonly tickets = new Map<string, { userId: number; expiresAt: number }>();

  constructor(private readonly ttlMs = 60_000) {}

  /** Null when the user already holds `maxPerUser` unused tickets. */
  issue(userId: number, now = Date.now(), maxPerUser = 20): { ticket: string; expiresAt: Date } | null {
    this.sweep(now);
    let held = 0;
    for (const entry of this.tickets.values()) if (entry.userId === userId) held++;
    if (held >= maxPerUser) return null;
    const ticket = opaqueToken();
    this.tickets.set(sha256Hex(ticket), { userId, expiresAt: now + this.ttlMs });
    return { ticket, expiresAt: new Date(now + this.ttlMs) };
  }

  consume(ticket: string, now = Date.now()): number | null {
    const key = sha256Hex(ticket);
    const entry = this.tickets.get(key);
    this.tickets.delete(key);
    return entry && entry.expiresAt >= now ? entry.userId : null;
  }

  private sweep(now: number): void {
    for (const [key, entry] of this.tickets) if (entry.expiresAt < now) this.tickets.delete(key);
  }
}

/** IPv6 clients are limited per /64 (one host usually owns the whole prefix). */
export function clientKey(ip: string): string {
  if (!ip.includes(":") || ip.startsWith("::ffff:")) return ip.replace(/^::ffff:/, "");
  const [head = "", tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).join(":")}::/64`;
}

const MAX_TRACKED_KEYS = 10_000;

/** Fixed-window counter per key (login attempts per IP: 10/min, SAD 08 §8.1). */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Seconds to wait, or 0 when the attempt is allowed. */
  take(key: string, now = Date.now()): number {
    // Evict the oldest windows (insertion order); clearing everything would reset attackers too.
    while (this.windows.size >= MAX_TRACKED_KEYS) this.windows.delete(this.windows.keys().next().value!);
    const window = this.windows.get(key);
    if (!window || now - window.start >= this.windowMs) {
      this.windows.delete(key);
      this.windows.set(key, { start: now, count: 1 });
      return 0;
    }
    window.count++;
    return window.count > this.limit ? Math.ceil((window.start + this.windowMs - now) / 1_000) : 0;
  }
}
