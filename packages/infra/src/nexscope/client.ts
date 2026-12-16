import { z } from "zod";

export const NEXSCOPE_ENDPOINT = "https://api.nexscope.ai/dl/productSearch";
const MAX_BYTES = 2 * 1024 * 1024;
const text = z.string().max(2000).nullish();
const id = z.union([z.string().max(200), z.number().int().nonnegative().safe()]).nullish();
const amount = z.union([z.number().finite().nonnegative(), z.string().regex(/^\d+(?:\.\d+)?$/)]).nullish();
export const nexscopeProductSchema = z.object({
  offerId: id, asin: id, title: text, asinUrl: text, shopId: id, shopUrl: text,
  company: text, price: amount, quantityBegin: amount, quantityPrices: text,
  currency: text, unit: text, levelName: text,
});
export type NexscopeProduct = z.infer<typeof nexscopeProductSchema>;
export interface NexscopePage { products: NexscopeProduct[]; total: number | null; credits: number | null; latencyMs: number }

/** Fixed, secret-free diagnostics. Never expose upstream messages, bodies or thrown transport errors. */
export class NexscopeError extends Error {
  constructor(public readonly code: "AUTH" | "FORBIDDEN" | "RATE_LIMITED" | "UPSTREAM" | "TIMEOUT" | "NETWORK" | "SCHEMA" | "BUSINESS" | "INPUT" | "REDIRECT", public readonly httpStatus: number | null = null) {
    super(`Nexscope: ${code}${httpStatus === null ? "" : ` (HTTP ${httpStatus})`}`);
  }
}
const requestSchema = z.strictObject({
  keyWord: z.string().trim().min(1).max(50).regex(/\p{Script=Han}/u),
  pageIndex: z.int().min(1).max(20), pageSize: z.int().min(10).max(100),
});

/** Strict expected data.products envelope: unfamiliar layouts fail closed, never become an empty success. */
export function parseNexscopeResponse(raw: unknown): Omit<NexscopePage, "latencyMs"> {
  const envelope = z.object({ code: z.union([z.number(), z.string()]), cost: z.unknown().optional(), data: z.unknown() }).safeParse(raw);
  if (!envelope.success) throw new NexscopeError("SCHEMA");
  if (envelope.data.code !== 0 && envelope.data.code !== "0") throw new NexscopeError("BUSINESS");
  const payload = z.object({ products: z.array(nexscopeProductSchema).max(100), total: z.number().int().nonnegative().optional() }).safeParse(envelope.data.data);
  if (!payload.success) throw new NexscopeError("SCHEMA");
  const cost = envelope.data.cost;
  const credits = typeof cost === "number" ? cost : typeof cost === "string" && /^\d+(?:\.\d+)?$/.test(cost) ? Number(cost) : NaN;
  return { products: payload.data.products, total: payload.data.total ?? null, credits: Number.isFinite(credits) && credits >= 0 ? credits : null };
}

export class NexscopeClient {
  #key: string;
  constructor(key: string, private readonly transport: typeof fetch = fetch) {
    if (!/^[a-zA-Z0-9_.-]{8,500}$/.test(key)) throw new NexscopeError("INPUT");
    this.#key = key;
  }
  async search(input: { keyWord: string; pageIndex: number; pageSize: number }): Promise<NexscopePage> {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) throw new NexscopeError("INPUT");
    const started = Date.now();
    const signal = AbortSignal.timeout(30_000);
    try {
      const response = await this.transport(NEXSCOPE_ENDPOINT, {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${this.#key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...parsed.data, cycle: "30", searchType: 1 }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const status = response.status;
        throw new NexscopeError(status === 401 ? "AUTH" : status === 403 ? "FORBIDDEN" : status === 429 ? "RATE_LIMITED" : status >= 300 && status < 400 ? "REDIRECT" : "UPSTREAM", status);
      }
      if (!response.body) throw new NexscopeError("SCHEMA");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > MAX_BYTES) throw new NexscopeError("SCHEMA");
          chunks.push(part.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      let raw: unknown;
      try { raw = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new NexscopeError("SCHEMA"); }
      // Upstream echo attacks must not persist the credential even in otherwise accepted fields.
      const clean = JSON.parse(JSON.stringify(raw).replaceAll(this.#key, "[REDACTED]")) as unknown;
      return { ...parseNexscopeResponse(clean), latencyMs: Date.now() - started };
    } catch (error) {
      if (error instanceof NexscopeError) throw error;
      throw new NexscopeError(signal.aborted ? "TIMEOUT" : "NETWORK");
    }
  }
}
