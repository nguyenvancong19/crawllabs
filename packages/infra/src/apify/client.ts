import { z } from "zod";
export class ApifyError extends Error {
  constructor(readonly code: string, readonly status: number | null = null) { super(`Apify: ${code}`); }
}
const runSchema = z.object({ usageTotalUsd: z.number().finite().nonnegative().nullable().optional(), startedAt: z.string().nullable().optional(), id: z.string().regex(/^[A-Za-z0-9]+$/), status: z.string(), defaultDatasetId: z.string().regex(/^[A-Za-z0-9]+$/).optional() });
export type ApifyRun = z.infer<typeof runSchema>;
export interface ApifyConfiguration { token: string; timeoutSeconds: number; maxChargeUsd: number }
export function apifyConfiguration(env: NodeJS.ProcessEnv): ApifyConfiguration | null {
  if (!env.APIFY_TOKEN?.trim()) return null;
  const timeoutSeconds = Number(env.APIFY_TIMEOUT_SECONDS ?? 600), maxChargeUsd = Number(env.APIFY_MAX_CHARGE_USD ?? 1);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 3600 || !Number.isFinite(maxChargeUsd) || maxChargeUsd <= 0 || maxChargeUsd > 100) throw new ApifyError("CONFIG");
  return { token: env.APIFY_TOKEN.trim(), timeoutSeconds, maxChargeUsd };
}
/** POST is never retried: a timeout may have created a billed run. GET retries are bounded. */
export class ApifyClient {
  constructor(private readonly config: ApifyConfiguration, private readonly transport: typeof fetch = fetch) {}
  private async request(path: string, method: "GET" | "POST", body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const signal = AbortSignal.timeout(30000);
      try {
        const response = await this.transport(`https://api.apify.com/v2/${path}`, {
          method, signal, redirect: "error", headers: { Authorization: `Bearer ${this.config.token}`, "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          const retry = method === "GET" && (response.status === 429 || response.status >= 500) && attempt < 2;
          if (retry) {
            const header = response.headers.get("retry-after");
            const seconds = header && /^\d+$/.test(header) ? Number(header) : 2 ** attempt;
            await new Promise(resolve => setTimeout(resolve, Math.min(seconds, 10) * 1000)); continue;
          }
          throw new ApifyError(response.status === 401 || response.status === 403 ? "AUTH" : response.status === 429 ? "RATE_LIMITED" : "UPSTREAM", response.status);
        }
        if (!response.body) throw new ApifyError("SCHEMA");
        const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
        try { for (;;) { const p = await reader.read(); if (p.done) break; bytes += p.value.byteLength; if (bytes > 8 * 1024 * 1024) throw new ApifyError("RESPONSE_TOO_LARGE"); chunks.push(p.value); } }
        finally { await reader.cancel().catch(() => undefined); }
        try { return JSON.parse(Buffer.concat(chunks).toString("utf8").replaceAll(this.config.token, "[REDACTED]")) as unknown; }
        catch { throw new ApifyError("SCHEMA"); }
      } catch (error) {
        if (error instanceof ApifyError) throw error;
        if (method === "GET" && attempt < 2) { await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt)); continue; }
        throw new ApifyError(method === "POST" ? "AMBIGUOUS_SUBMIT" : signal.aborted ? "TIMEOUT" : "NETWORK");
      }
    }
  }
  async start(actor: string, input: unknown): Promise<ApifyRun> {
    if (!/^[a-zA-Z0-9_-]+~[a-zA-Z0-9_-]+$/.test(actor)) throw new ApifyError("INPUT");
    const response = await this.request(`acts/${actor}/runs?timeout=${this.config.timeoutSeconds}&maxTotalChargeUsd=${this.config.maxChargeUsd}`, "POST", input);
    try { return this.parseRun(response); } catch { throw new ApifyError("AMBIGUOUS_SUBMIT"); }
  }
  async abort(id: string): Promise<void> { this.id(id); await this.request(`actor-runs/${id}/abort`, "POST", {}); }
  async getRun(id: string): Promise<ApifyRun> { this.id(id); return this.parseRun(await this.request(`actor-runs/${id}`, "GET")); }
  async items(id: string, offset: number, limit = 50): Promise<unknown[]> {
    this.id(id);
    const data = await this.request(`datasets/${id}/items?format=json&clean=true&offset=${offset}&limit=${limit}`, "GET");
    if (!Array.isArray(data)) throw new ApifyError("SCHEMA"); return data;
  }
  private id(id: string) { if (!/^[A-Za-z0-9]+$/.test(id)) throw new ApifyError("INPUT"); }
  private parseRun(raw: unknown): ApifyRun {
    const parsed = z.object({ data: runSchema }).safeParse(raw);
    if (!parsed.success) throw new ApifyError("SCHEMA"); return parsed.data.data;
  }
}
