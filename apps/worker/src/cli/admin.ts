/**
 * Operator CLI until the web UI covers these flows (plan Bước 7): pre-flight checks, provider
 * secrets, config versions, runs and exports. `make admin ARGS="help"` lists the commands.
 * Secrets are read from stdin (hidden on a terminal) and never printed.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { keywordsConfigSchema, llmConfigIssues, llmConfigSchema, SERP_SOURCES, targetCity } from "@sourcinghub/core";
import {
  activeConfigIds,
  addJob,
  CONFIG_KINDS,
  createDb,
  createExportFile,
  createUser,
  listHosts,
  listUsers,
  upsertHost,
  updateUser,
  findUserForLogin,
  createPool,
  createRun,
  getRun,
  recoverRunWork,
  loadConfigVersions,
  saveConfigVersion,
  seedConfigVersions,
  type ConfigKind,
  type Db,
} from "@sourcinghub/db";
import { hash } from "@node-rs/argon2";
import { createBlobStore, hostSecretName, S3BlobStore, SecretBox, SecretStore } from "@sourcinghub/infra";
import { sql } from "kysely";
import { parse, stringify } from "yaml";

import { CONFIG_SCHEMAS, readDefaultConfigs } from "../run-config.ts";
import { loadWorkerSettings } from "../settings.ts";
import { TASKS } from "../tasks/names.ts";
import { out, UsageError, userPath } from "./common.ts";
import { batchExport, batchList, combinedExport } from "./batch.ts";
import { proxyAdd, proxyApprove, proxyDisable, proxyList, proxyTest } from "./proxy.ts";
import { runFunnel, runQuality } from "./quality.ts";
import { reanalyzeRun } from "./reanalyze.ts";
import { rescorePreview } from "./rescore.ts";
import { exportDownload, runStatus, runWait } from "./run-report.ts";

const USAGE = `Usage: make admin ARGS="<command>"

  doctor                                  kiểm tra DB, blob, KEK, secret, cấu hình LLM trước khi chạy thật
  secret set <name>                       lưu secret (đọc từ stdin, ẩn khi gõ): dataforseo | openai | deepseek | …
  secret list                             tên các secret đã lưu (không in giá trị)
  user create --email a@b.c [--role admin|operator|viewer]
                                          tạo tài khoản đăng nhập web (mật khẩu ≥ 12 ký tự, gõ ẩn); email đã có thì đặt lại mật khẩu
  user list                               tài khoản web
  host add --id sg --url http://127.0.0.1:8788 [--capacity 2]
                                          đăng ký máy chủ trình duyệt; token lấy từ BROWSER_HOST_TOKEN (hoặc stdin)
  host list                               máy chủ trình duyệt đã đăng ký
  config show <kind>                      in YAML của version đang active
  config set <kind> <file.yaml>           kiểm schema rồi lưu + kích hoạt version mới
  run create --brands a,b --city c --types x,y [--sources baidu,bing_cn] [--extra "kw1;kw2"] [--id-only]
  run list                                20 run gần nhất
  run status <runId>                      tiến độ, truy vấn, trang, chi phí, snapshot, file export
  run recover <runId>                     khôi phục job trích xuất/tổng hợp còn thiếu, không gửi lại SERP
  run quality <runId>                     kiểm tra chất lượng trước khi gửi khách (exit 0 đạt, 1 cần xem lại, 2 chặn)
  run funnel <runId>                      nhà cung cấp rớt ở bước nào trước Shortlist, tiêu chí nào thiếu điểm
  run reanalyze <runId>                   trích lại tín hiệu (brand, bán sỉ, tên công ty) từ trang đã lưu, rồi tính lại
  run rescore <out-file> <runId> [runId…] [--force]
                                          xem trước nhóm A–D theo cấu hình mặc định trong repo (không lưu gì)
  run wait <runId> [--timeout 3600] [--out file.xlsx] [--force]
                                          theo dõi tới khi run xong + file export sẵn sàng, rồi tải về
  export create <runId> [--format xlsx|csv] [--link ui|signed]
  export download <exportId> <out-file> [--force]
  export combine <out-file> <runId> [runId…] [--force]
                                          một file cho nhiều run: mỗi nhà cung cấp một dòng, gộp trùng
  proxy add <label> <http://user@host:port> hỏi mật khẩu riêng (ẩn); http, https hoặc socks5
  proxy test <label>                      IP ra, quốc gia, độ trễ (bắt buộc trước khi bật)
  proxy approve <label> --ref "<duyệt>"   ghi tham chiếu duyệt của Bên A (HĐ 6.4) và bật proxy
  proxy disable <label> | proxy list
                                          dùng cho website khi cần: website.proxy.label trong cấu hình sources
  batch list                              20 đợt Excel gần nhất (id, số run)
  batch export <batchId> <out-file> [--force]
                                          file tổng hợp cả đợt: mỗi nhà cung cấp một dòng, gộp trùng giữa các brand

  kind: ${CONFIG_KINDS.join(" | ")}`;

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined || value === "") throw new UsageError(`Thiếu ${what}`);
  return value;
}

function positiveInt(value: string | undefined, what: string): number {
  const n = Number(need(value, what));
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`${what} phải là số nguyên dương`);
  return n;
}

function configKind(value: string | undefined): ConfigKind {
  const kind = need(value, "kind") as ConfigKind;
  if (!CONFIG_KINDS.includes(kind)) throw new UsageError(`kind không hợp lệ: ${kind}`);
  return kind;
}

const csv = (value: string | undefined) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

function secretStore(db: Db): SecretStore {
  if (!process.env.SECRETS_KEK) throw new Error("SECRETS_KEK chưa đặt trong .env (xem .env.example)");
  return new SecretStore(db, SecretBox.fromEnv(process.env));
}

/** Reads a secret without echoing it on a terminal; piped input is read whole. */
async function readSecret(label: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  process.stderr.write(`Nhập ${label} rồi Enter (không hiện trên màn hình): `);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (data: Buffer) => {
      const text = data.toString("utf8");
      // Arrow keys and other escape sequences are not part of a secret.
      if (text.startsWith("\u001b")) return;
      for (const ch of text) {
        if (ch === "\r" || ch === "\n") return done(() => resolve(value.trim()));
        if (ch === "\u0003") return done(() => reject(new Error("Đã hủy")));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    const done = (finish: () => void) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
      finish();
    };
    stdin.on("data", onData);
  });
}

async function activeBody(db: Db, kind: ConfigKind): Promise<Record<string, unknown>> {
  const ids = await activeConfigIds(db);
  const [version] = await loadConfigVersions(db, ids[kind] === undefined ? [] : [ids[kind]]);
  if (!version) throw new Error(`Chưa có version ${kind} active (chạy worker một lần để seed mặc định)`);
  return version.body as Record<string, unknown>;
}

type Check = () => Promise<string | null>;

async function doctor(db: Db): Promise<boolean> {
  let ok = true;
  /** `warn` checks only limit the run (e.g. no LLM → rules only); failures block a real run. */
  const check = async (label: string, fn: Check, severity: "fail" | "warn" = "fail") => {
    let problem: string | null;
    try {
      problem = await fn();
    } catch (error) {
      problem = (error as Error).message;
    }
    out(`${problem ? (severity === "fail" ? "✗" : "⚠") : "✓"} ${label}${problem ? ` — ${problem}` : ""}`);
    if (problem && severity === "fail") ok = false;
  };
  await check("PostgreSQL + migration", async () => {
    const { rows } = await sql<{ n: string }>`SELECT count(*) AS n FROM public.schema_migration`.execute(db);
    return Number(rows[0]!.n) >= 2 ? null : "thiếu migration — chạy make migrate";
  });
  await check("graphile-worker schema", async () => {
    await sql`SELECT 1 FROM graphile_worker.jobs LIMIT 1`.execute(db);
    return null;
  });
  await check("Blob store (S3/MinIO)", async () => {
    const blob = createBlobStore();
    // A fresh MinIO has no bucket yet; production buckets are provisioned and already exist.
    if (blob instanceof S3BlobStore) await blob.ensureBucket();
    const key = "healthcheck/doctor.txt";
    await blob.put(key, Buffer.from(new Date().toISOString()), { contentType: "text/plain" });
    await blob.get(key);
    return null;
  });
  await check("SECRETS_KEK", async () => (process.env.SECRETS_KEK ? (SecretBox.fromEnv(process.env), null) : "chưa đặt"));
  if (!process.env.SECRETS_KEK) return false;
  const secrets = secretStore(db);
  await check("secret dataforseo", async () => {
    const raw = await secrets.get("dataforseo");
    if (raw === null) return 'chưa lưu — make admin ARGS="secret set dataforseo" với {"login": "...", "password": "..."}';
    const malformed = 'sai dạng, cần {"login": "...", "password": "..."}';
    let value: { login?: unknown; password?: unknown };
    try {
      value = JSON.parse(raw) as typeof value;
    } catch {
      return malformed; // never show the parser message: it quotes the start of the secret
    }
    return typeof value?.login === "string" && typeof value.password === "string" ? null : malformed;
  });
  const parsedLlm = llmConfigSchema.safeParse(await activeBody(db, "llm"));
  if (!parsedLlm.success) {
    await check("cấu hình llm", async () => `không đúng schema: ${parsedLlm.error.message}`);
    return false;
  }
  const llm = parsedLlm.data;
  const issues = [...new Set(llmConfigIssues(llm))];
  const rulesOnly = "run vẫn chạy được nhưng chỉ trích bằng luật (không LLM)";
  await check("cấu hình llm (model + pricing)", async () => (issues.length === 0 ? null : `${issues.join("; ")} → ${rulesOnly}`), "warn");
  const used = new Set(Object.values(llm.tasks).flatMap((t) => [t.model, ...t.fallbacks]).map((ref) => ref.split("/")[0]!));
  for (const provider of used) {
    const secret = llm.providers[provider]?.secret;
    if (!secret) continue;
    const missing = `chưa lưu — make admin ARGS="secret set ${secret}" (${rulesOnly})`;
    await check(`secret ${secret} (LLM ${provider})`, async () => ((await secrets.get(secret)) === null ? missing : null), "warn");
  }
  return ok;
}

async function runCreate(db: Db, args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      brands: { type: "string" },
      city: { type: "string" },
      types: { type: "string" },
      sources: { type: "string" },
      extra: { type: "string" },
      mode: { type: "string" },
      "id-only": { type: "boolean" },
    },
  });
  const keywords = keywordsConfigSchema.parse(await activeBody(db, "keywords"));
  const brandKeys = csv(need(values.brands, "--brands"));
  const supplierTypes = csv(need(values.types, "--types"));
  const cityKey = need(values.city, "--city");
  const sources = values.sources ? csv(values.sources) : ["baidu"];
  const unknown = [
    ...brandKeys.filter((k) => !keywords.brands[k]).map((k) => `brand ${k} (có: ${Object.keys(keywords.brands).join(", ")})`),
    ...(targetCity(keywords, cityKey) ? [] : [`city ${cityKey} (có: ${Object.keys(keywords.cities).join(", ")} hoặc mã khu vực như 4401, 440106)`]),
    ...supplierTypes.filter((k) => !keywords.supplier_types[k]).map((k) => `type ${k} (có: ${Object.keys(keywords.supplier_types).join(", ")})`),
    ...sources.filter((s) => ![...SERP_SOURCES, "alibaba1688"].includes(s)).map((s) => `source ${s} (có: ${SERP_SOURCES.join(", ")}, alibaba1688)`),
  ];
  if (unknown.length > 0) throw new UsageError(`Không có trong keywords/sources đang active: ${unknown.join("; ")}`);
  const mode = values.mode === "batch" ? "batch" : "realtime";
  const extraKeywords = (values.extra ?? "").split(";").map((s) => s.trim()).filter(Boolean);
  const runId = await db.transaction().execute(async (tx) => {
    const id = await createRun(tx, { brandKeys, cityKey, supplierTypes, sources, extraKeywords, mode });
    await addJob(tx, TASKS.keywordWave, { runId: id }, { queueName: `run:${id}` });
    return id;
  });
  if (values["id-only"]) out(String(runId));
  else out(`Run #${runId} đã tạo (queued). Worker phải đang chạy (make worker). Theo dõi: make admin ARGS="run wait ${runId}"`);
}

async function runList(db: Db): Promise<void> {
  const runs = await db.selectFrom("run").select(["id", "status", "brand_keys", "city_key", "sources", "created_at"]).orderBy("id", "desc").limit(20).execute();
  for (const r of runs) out(`#${r.id}\t${r.status}\t${r.brand_keys.join(",")}\t${r.city_key}\t${r.sources.join(",")}\t${r.created_at.toISOString()}`);
}

async function exportCreate(db: Db, args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { format: { type: "string" }, link: { type: "string" } } });
  const runId = positiveInt(positionals[0], "runId");
  const run = await getRun(db, runId);
  if (!run) throw new UsageError(`Không có run #${runId}`);
  const snapshot = await db.selectFrom("run_snapshot").select("id").where("run_id", "=", String(runId)).orderBy("seq", "desc").executeTakeFirst();
  if (!snapshot) throw new UsageError(`Run #${runId} chưa có snapshot`);
  const format = values.format === "csv" ? "csv" : "xlsx";
  const linkMode = values.link === "signed" ? "signed" : "ui";
  if (linkMode === "signed" && !process.env.EVIDENCE_LINK_SECRET) throw new UsageError("--link signed cần EVIDENCE_LINK_SECRET trong .env của worker");
  const exportConfigVersionId = run.configVersions.export ?? (await activeConfigIds(db)).export;
  if (exportConfigVersionId === undefined) throw new Error("Không có version export");
  const exportId = await db.transaction().execute(async (tx) => {
    const fileId = await createExportFile(tx, { runId, snapshotId: Number(snapshot.id), format, linkMode, exportConfigVersionId });
    await addJob(tx, TASKS.export, { exportId: fileId }, { jobKey: `export:${fileId}`, maxAttempts: 3 });
    return fileId;
  });
  out(`Export #${exportId} đã xếp hàng; worker sẽ tạo file. Kiểm: make admin ARGS="run status ${runId}"`);
}

async function main(argv: string[]): Promise<number> {
  const [group, action, ...rest] = argv;
  if (!group || group === "help") {
    out(USAGE);
    return 0;
  }
  const settings = loadWorkerSettings();
  const pool = createPool({ databaseUrl: settings.DATABASE_URL, schema: settings.DB_SCHEMA, max: 2, onError: (error) => process.stderr.write(`pg: ${error.message}\n`) });
  const db = createDb(pool);
  try {
    // Fresh databases get the repo defaults, as the worker would on its first start.
    await seedConfigVersions(db, readDefaultConfigs(settings.CONFIG_DEFAULTS_DIR));
    switch (`${group} ${action ?? ""}`.trim()) {
      case "doctor":
        return (await doctor(db)) ? 0 : 1;
      case "secret set": {
        const name = need(rest[0], "tên secret");
        if (!/^[a-z0-9_-]{1,64}$/.test(name)) throw new UsageError("tên secret chỉ gồm a-z 0-9 _ -");
        const store = secretStore(db);
        const value = await readSecret(`giá trị secret "${name}"`);
        if (!value) throw new UsageError("Giá trị rỗng");
        await store.put(name, value, null);
        out(`Đã lưu secret "${name}" (${value.length} ký tự, mã hóa AES-256-GCM)`);
        return 0;
      }
      case "user create": {
        const { values } = parseArgs({ args: rest, options: { email: { type: "string" }, role: { type: "string" } } });
        const email = need(values.email, "--email").toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UsageError("--email không hợp lệ");
        const role = (values.role ?? "admin") as "admin" | "operator" | "viewer";
        if (!["admin", "operator", "viewer"].includes(role)) throw new UsageError("--role phải là admin, operator hoặc viewer");
        const password = await readSecret(`mật khẩu cho ${email}`);
        if (password.length < 12) throw new UsageError("Mật khẩu phải dài ít nhất 12 ký tự");
        const passwordHash = await hash(password);
        const existing = await findUserForLogin(db, email);
        if (existing) {
          await updateUser(db, existing.id, { passwordHash, role, isActive: true });
          out(`Đã đặt lại mật khẩu và quyền ${role} cho ${email}`);
        } else {
          await createUser(db, { email, passwordHash, role });
          out(`Đã tạo tài khoản ${email} (${role})`);
        }
        return 0;
      }
      case "host add": {
        const { values } = parseArgs({ args: rest, options: { id: { type: "string" }, url: { type: "string" }, capacity: { type: "string" } } });
        const id = need(values.id, "--id");
        if (!/^[a-z0-9-]{1,32}$/.test(id)) throw new UsageError("--id chỉ gồm a-z 0-9 -");
        const baseUrl = need(values.url, "--url");
        if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(baseUrl)) throw new UsageError("--url dạng http://host:port");
        const capacity = values.capacity ? positiveInt(values.capacity, "--capacity") : 2;
        const token = process.env.BROWSER_HOST_TOKEN || (await readSecret(`token của máy chủ trình duyệt "${id}"`));
        if (token.length < 32) throw new UsageError("Token phải dài ≥ 32 ký tự (BROWSER_HOST_TOKEN)");
        await secretStore(db).put(hostSecretName(id), token, null);
        await upsertHost(db, { id, baseUrl, tokenHash: createHash("sha256").update(token).digest("hex"), capacity });
        out(`Đã đăng ký máy chủ trình duyệt "${id}" (${baseUrl}, ${capacity} trình duyệt)`);
        return 0;
      }
      case "host list": {
        for (const h of await listHosts(db)) out(`${h.id}\t${h.baseUrl}\t${h.status}\t${h.running}/${h.capacity}\t${h.lastSeenAt?.toISOString() ?? "-"}`);
        return 0;
      }
      case "user list": {
        for (const u of await listUsers(db)) out(`${u.id}\t${u.email}\t${u.role}\t${u.isActive ? "active" : "disabled"}`);
        return 0;
      }
      case "secret list": {
        const rows = await db.selectFrom("provider_secret").select(["provider", "updated_at"]).orderBy("provider").execute();
        for (const r of rows) out(`${r.provider}\t${r.updated_at.toISOString()}`);
        return 0;
      }
      case "config show":
        out(stringify(await activeBody(db, configKind(rest[0]))));
        return 0;
      case "config set": {
        const kind = configKind(rest[0]);
        const body = parse(await readFile(userPath(need(rest[1], "file.yaml")), "utf8")) as unknown;
        const checked = CONFIG_SCHEMAS[kind].safeParse(body);
        if (!checked.success || typeof body !== "object" || body === null) {
          throw new UsageError(`File không đúng schema ${kind}:\n${checked.error ? checked.error.message : "không phải object"}`);
        }
        const version = await saveConfigVersion(db, kind, body as Record<string, unknown>, { activate: true, note: "admin cli" });
        out(`${kind} version #${version.id} active (áp dụng cho run tạo sau lúc này)`);
        if (kind === "llm") for (const issue of llmConfigIssues(llmConfigSchema.parse(body))) out(`  ! ${issue}`);
        return 0;
      }
      case "run create":
        await runCreate(db, rest);
        return 0;
      case "run list":
        await runList(db);
        return 0;
      case "run quality":
        return await runQuality(db, positiveInt(rest[0], "runId"));
      case "run funnel":
        await runFunnel(db, positiveInt(rest[0], "runId"));
        return 0;
      case "run rescore": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { force: { type: "boolean" } } });
        const [file, ...ids] = positionals;
        if (ids.length === 0) throw new UsageError("Cần ít nhất một runId: run rescore <out-file> <runId> [runId…]");
        out(`Đã lưu ${await rescorePreview(db, ids.map((id) => positiveInt(id, "runId")), need(file, "out-file"), values.force === true, settings.CONFIG_DEFAULTS_DIR)}`);
        return 0;
      }
      case "run reanalyze":
        await reanalyzeRun(db, createBlobStore(), positiveInt(rest[0], "runId"));
        return 0;
      case "run recover":
        out(JSON.stringify(await recoverRunWork(db, positiveInt(rest[0], "runId"))));
        return 0;
      case "run status":
        await runStatus(db, positiveInt(rest[0], "runId"));
        return 0;
      case "run wait": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { timeout: { type: "string" }, interval: { type: "string" }, out: { type: "string" }, force: { type: "boolean" } },
        });
        return await runWait(db, positiveInt(positionals[0], "runId"), {
          timeoutS: values.timeout ? positiveInt(values.timeout, "--timeout") : 3_600,
          intervalS: values.interval ? positiveInt(values.interval, "--interval") : 15,
          outFile: values.out ?? null,
          force: values.force === true,
        });
      }
      case "export create":
        await exportCreate(db, rest);
        return 0;
      case "export download": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { force: { type: "boolean" } } });
        out(`Đã lưu ${await exportDownload(db, positiveInt(positionals[0], "exportId"), need(positionals[1], "out-file"), values.force === true)}`);
        return 0;
      }
      case "export combine": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { force: { type: "boolean" } } });
        const [file, ...ids] = positionals;
        if (ids.length === 0) throw new UsageError("Cần ít nhất một runId: export combine <out-file> <runId> [runId…]");
        out(`Đã lưu ${await combinedExport(db, ids.map((id) => positiveInt(id, "runId")), need(file, "out-file"), values.force === true)}`);
        return 0;
      }
      case "proxy add":
        await proxyAdd(db, need(rest[0], "tên proxy"), need(rest[1], "địa chỉ proxy"), readSecret);
        return 0;
      case "proxy list":
        await proxyList(db);
        return 0;
      case "proxy test":
        return await proxyTest(db, need(rest[0], "tên proxy"));
      case "proxy approve": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { ref: { type: "string" } } });
        await proxyApprove(db, need(positionals[0], "tên proxy"), values.ref);
        return 0;
      }
      case "proxy disable":
        await proxyDisable(db, need(rest[0], "tên proxy"));
        return 0;
      case "batch list":
        await batchList(db);
        return 0;
      case "batch export": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { force: { type: "boolean" } } });
        out(`Đã lưu ${await batchExport(db, need(positionals[0], "batchId"), need(positionals[1], "out-file"), values.force === true)}`);
        return 0;
      }
      default:
        throw new UsageError(`Lệnh không rõ: ${argv.join(" ")}`);
    }
  } finally {
    await db.destroy();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n${error instanceof UsageError ? `\n${USAGE}\n` : ""}`);
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
