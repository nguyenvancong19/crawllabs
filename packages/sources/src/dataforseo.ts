/**
 * DataForSEO SERP client for Baidu and Bing (SAD 05 §5.2). Only `task_post` and `live` are billed;
 * `task_get` and `tasks_ready` are free. Status codes (docs.dataforseo.com/v3/appendix/errors):
 * 20000 ok, 20100 task created, 40601 task handed / 40602 task in queue (still pending),
 * 40401 task not found, 40100 unauthorised, 40210 insufficient funds, 40202 rate limit.
 */
import { z } from "zod";

export type SerpEngine = "baidu" | "bing";

export interface SerpTaskParams {
  readonly keyword: string;
  readonly locationCode: number;
  readonly languageCode: string;
  readonly depth: number;
  /** Echoed back by tasks_ready; lets a crashed worker find the task it posted. */
  readonly tag: string;
}

export interface SerpItem {
  readonly type: string;
  readonly rankAbsolute: number;
  readonly url: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly domain: string | null;
}

export type TaskResult = { readonly status: "pending" } | { readonly status: "ok"; readonly items: readonly SerpItem[] };

export class DataForSeoError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(`DataForSEO ${code}: ${message}`);
    this.name = "DataForSeoError";
  }

  /** Worth retrying later without operator action. */
  get retryable(): boolean {
    return this.code === 40202 || this.code >= 50000 || this.code === 0;
  }

  /**
   * The account itself is unusable (wrong API login/password, IP not allowed, no funds): every
   * query would fail the same way, so the source stops until the operator fixes the account.
   */
  get accountProblem(): boolean {
    return ACCOUNT_CODES.has(this.code);
  }

  /** What the operator should do, in the UI's language. */
  get operatorHint(): string {
    if (this.code === 40100 || this.code === 40104) {
      return "DataForSEO từ chối tài khoản (sai API login/password hoặc IP chưa được phép). Lấy API login/password ở app.dataforseo.com → API Access rồi nhập lại trong Cài đặt → Nguồn dữ liệu.";
    }
    if (this.code === 40200 || this.code === 40210) return "Tài khoản DataForSEO hết tiền hoặc chưa thanh toán. Nạp thêm ở app.dataforseo.com rồi chạy lại.";
    return this.message;
  }
}

const PENDING_CODES = new Set([40601, 40602]);
/** The search ran and found nothing: a normal, empty result (not an error). */
const NO_RESULTS = 40102;
/**
 * Account-level refusals only (not authorised, IP not allowed, payment required, no funds). Other
 * 4xxxx codes are per task (40102 no results, 40501 invalid field…) and must not stop a source.
 */
const ACCOUNT_CODES: ReadonlySet<number> = new Set([40100, 40104, 40200, 40210]);

const itemSchema = z
  .object({
    type: z.string(),
    rank_absolute: z.number().nullish(),
    url: z.string().nullish(),
    title: z.string().nullish(),
    description: z.string().nullish(),
    domain: z.string().nullish(),
  })
  .loose();

const taskSchema = z
  .object({
    id: z.string(),
    status_code: z.number(),
    status_message: z.string(),
    cost: z.number().nullish(),
    tag: z.string().nullish(),
    result: z.array(z.unknown()).nullish(),
  })
  .loose();

const envelopeSchema = z.object({ status_code: z.number(), status_message: z.string(), tasks: z.array(taskSchema).nullish() }).loose();

const readySchema = z.object({ id: z.string(), tag: z.string().nullish() }).loose();
const resultSchema = z.object({ items: z.array(itemSchema).nullish() }).loose();

export interface DataForSeoOptions {
  readonly login: string;
  readonly password: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

function toItems(result: readonly unknown[] | null | undefined): SerpItem[] {
  const items = result?.[0] === undefined ? [] : (resultSchema.parse(result[0]).items ?? []);
  return items
    .filter((item) => typeof item.url === "string" && item.url.length > 0)
    .map((item) => ({
      type: item.type,
      rankAbsolute: item.rank_absolute ?? 0,
      url: item.url!,
      title: item.title ?? null,
      description: item.description ?? null,
      domain: item.domain ?? null,
    }));
}

export class DataForSeoClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly authorization: string;

  constructor(options: DataForSeoOptions) {
    this.baseUrl = (options.baseUrl ?? "https://api.dataforseo.com").replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.authorization = `Basic ${Buffer.from(`${options.login}:${options.password}`).toString("base64")}`;
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown) {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: { authorization: this.authorization, "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new DataForSeoError(0, `network error: ${(error as Error).message}`);
    }
    const json: unknown = await response.json().catch(() => null);
    const parsed = envelopeSchema.safeParse(json);
    if (!parsed.success) throw new DataForSeoError(response.status >= 500 ? 50000 : 0, `unexpected response (HTTP ${response.status})`);
    if (parsed.data.status_code !== 20000) throw new DataForSeoError(parsed.data.status_code, parsed.data.status_message);
    const task = parsed.data.tasks?.[0];
    if (!task) throw new DataForSeoError(0, "response without task");
    return task;
  }

  private static body(params: SerpTaskParams, live = false) {
    const depth = Math.max(10, Math.min(live ? 200 : 700, Math.floor(params.depth)));
    return [
      {
        keyword: params.keyword,
        location_code: params.locationCode,
        language_code: params.languageCode,
        depth,
        max_crawl_pages: Math.ceil(depth / 10),
        tag: params.tag,
      },
    ];
  }

  /** Posts one task (billed); returns its id and cost. */
  async postTask(engine: SerpEngine, params: SerpTaskParams): Promise<{ taskId: string; costUsd: number }> {
    const task = await this.call("POST", `/v3/serp/${engine}/organic/task_post`, DataForSeoClient.body(params));
    if (task.status_code !== 20100) throw new DataForSeoError(task.status_code, task.status_message);
    return { taskId: task.id, costUsd: task.cost ?? 0 };
  }

  /** Free; `pending` while the task is handed or queued. */
  async getTask(engine: SerpEngine, taskId: string): Promise<TaskResult> {
    const task = await this.call("GET", `/v3/serp/${engine}/organic/task_get/advanced/${encodeURIComponent(taskId)}`);
    if (PENDING_CODES.has(task.status_code)) return { status: "pending" };
    if (task.status_code === NO_RESULTS) return { status: "ok", items: [] };
    if (task.status_code !== 20000) throw new DataForSeoError(task.status_code, task.status_message);
    return { status: "ok", items: toItems(task.result) };
  }

  /** Live mode: one billed call returning the SERP immediately. */
  async live(engine: SerpEngine, params: SerpTaskParams): Promise<{ items: SerpItem[]; costUsd: number }> {
    const task = await this.call("POST", `/v3/serp/${engine}/organic/live/advanced`, DataForSeoClient.body(params, true));
    if (task.status_code === NO_RESULTS) return { items: [], costUsd: task.cost ?? 0 };
    if (task.status_code !== 20000) throw new DataForSeoError(task.status_code, task.status_message);
    return { items: toItems(task.result), costUsd: task.cost ?? 0 };
  }

  /** Free account check: login and remaining balance (USD). Throws DataForSeoError on bad credentials. */
  async userData(): Promise<{ login: string | null; balanceUsd: number | null }> {
    const task = await this.call("GET", "/v3/appendix/user_data");
    if (task.status_code !== 20000) throw new DataForSeoError(task.status_code, task.status_message);
    const info = (task.result?.[0] ?? {}) as { login?: unknown; money?: { balance?: unknown } };
    return {
      login: typeof info.login === "string" ? info.login : null,
      balanceUsd: typeof info.money?.balance === "number" ? info.money.balance : null,
    };
  }

  /** Free; completed, not yet collected tasks (last 3 days). Used to recover a post whose answer was lost. */
  async findReadyTask(engine: SerpEngine, tag: string): Promise<string | null> {
    const task = await this.call("GET", `/v3/serp/${engine}/organic/tasks_ready`);
    const ready = (task.result ?? []).map((entry) => readySchema.safeParse(entry)).flatMap((r) => (r.success ? [r.data] : []));
    return ready.find((entry) => entry.tag === tag)?.id ?? null;
  }
}

export function engineOf(source: string): SerpEngine {
  if (source === "baidu") return "baidu";
  if (source === "bing_cn" || source === "baidu_b2b") return "bing";
  throw new Error(`Not a SERP source: ${source}`);
}
