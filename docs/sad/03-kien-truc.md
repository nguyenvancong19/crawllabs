# 03 — Kiến trúc

## 3.1 Tech stack

| Lớp | Lựa chọn | Ghi chú | ADR |
|---|---|---|---|
| Ngôn ngữ | **Node.js 22 LTS + TypeScript 5.9** (strict), pnpm workspace (`pnpm-lock.yaml` có integrity hash) | Một ngôn ngữ cho backend và web | [0013](../adr/0013-nodejs-typescript-backend.md) |
| API | Fastify 5 + zod 4; bảng operation trong `@sourcinghub/contracts` | Sinh OpenAPI 3.1 cho web UI (openapi-typescript) | [0013](../adr/0013-nodejs-typescript-backend.md) |
| Queue | **graphile-worker** trên PostgreSQL | `runAt`, `jobKey` (debounce), `queueName` (tuần tự theo khóa), retry, crontab | [0001](../adr/0001-queue-procrastinate.md), [0013](../adr/0013-nodejs-typescript-backend.md) |
| DB | PostgreSQL 16 (`pg_trgm`, `unaccent`) | Dữ liệu nghiệp vụ + queue + rate limiter + event | — |
| Truy cập DB | `pg` + Kysely; migration SQL forward-only có checksum (`@sourcinghub/db`) | | [0013](../adr/0013-nodejs-typescript-backend.md) |
| HTTP | undici (`allowH2`) + retry/backoff tự viết + iconv-lite/chardet (GBK, GB18030) | | — |
| Trình duyệt | Playwright `run-server` (pool headless); Chromium headed + noVNC cho 1688 | | [0005](../adr/0005-human-task-checkpoint.md) |
| Parse | node-html-parser + @mozilla/readability (trên linkedom) | | — |
| SERP | DataForSEO (Baidu, Bing) sau interface `SerpProvider` | Standard queue cho lô, Live khi cần nhanh | — |
| LLM | `LLMGateway` của ta, bên dưới là Vercel AI SDK | OpenAI, Anthropic, Gemini, DeepSeek, Qwen, OpenRouter | [0003](../adr/0003-llm-gateway.md), [0013](../adr/0013-nodejs-typescript-backend.md) |
| Chuẩn hóa | libphonenumber-js, opencc-js, tldts, re2-wasm; checksum USCC, tách địa chỉ, fuzz (tương thích rapidfuzz) tự viết trong `@sourcinghub/core` | | — |
| Blob | S3-compatible (AWS SDK v3): Cloudflare R2 (prod) / MinIO (dev, tùy chọn prod) | | [0004](../adr/0004-blob-storage.md) |
| Xuất | exceljs (ghi streaming), CSV | | — |
| Realtime | SSE + PG LISTEN/NOTIFY + bảng `run_event` | | [0006](../adr/0006-realtime-sse.md) |
| Auth | JWT (jose) + refresh cookie, argon2 (@node-rs/argon2), RBAC, API key | | — |
| Thông báo | Telegram Bot API, SMTP, webhook → n8n | | — |
| Proxy | Caddy 2 | | — |
| Đóng gói | Docker Compose v2 với profiles | | — |
| Quan sát | pino, prom-client, VictoriaMetrics + VictoriaLogs + Grafana, Sentry/GlitchTip, healthchecks.io | | — |
| Backup | restic → R2/B2; `mc mirror` nếu dùng MinIO | | — |

## 3.2 Container

```
                    ┌──────────────────────────────── edge network ───────────────────────────────┐
 Người dùng ─HTTPS─▶│ caddy ──▶ web (UI) │ api ×N │ /vnc → chrome-1688:6080 (ws) │ /n8n → n8n     │
                    └────────────────────────────────────┬────────────────────────────────────────┘
                    ┌──────────────────────────────── internal network ───────────────────────────┐
                    │ postgres (sourcing, n8n)   scheduler ×1   worker-io ×N   worker-llm ×N      │
                    │ worker-pipeline ×1   worker-1688 ×(1/tài khoản)   browser-pool ×N           │
                    │ chrome-1688 (CDP :9222 chỉ nội bộ)   minio (tùy chọn)   vm/vlogs/grafana     │
                    └─────────────────────────────────────────────────────────────────────────────┘
                                 │ egress: DataForSEO, LLM, website DN, 1688, R2, Telegram
```

| Service | Profile | Replica | Hàng đợi / vai trò | Trạng thái |
|---|---|---|---|---|
| `caddy` | core | 1 | TLS, route | Không |
| `web` | core | 1+ | Web UI | Không |
| `api` | core | 1–N | REST, SSE | Không |
| `migrate` | core | one-shot | `pnpm --filter @sourcinghub/db migrate`, `graphile-worker --schema-only` | — |
| `scheduler` | core | **1** | Periodic tasks | Không |
| `worker-io` | core | 1–N | `serp`, `fetch`, `upload`, `serp_poll` | Không |
| `worker-llm` | core | 1–N | `llm`, `llm_batch_poll` | Không |
| `worker-pipeline` | core | 1–N | `pipeline` (tuần tự theo run bằng `queueName=run:{id}`) | Không |
| `worker-1688` | browser1688 | 1 (concurrency = số profile tối đa) | `src_1688` (mỗi job xin lease một profile) | Không |
| `browser-pool` | core | 1–N | Playwright server | Không |
| `browser-host-<node>` | browser1688 | 1/node | Agent quản lý N profile: mỗi profile một Xvfb + Chromium + x11vnc + websockify; proxy WS cho VNC | **Có** (volume user-data-dir) |
| `postgres` | core | 1 | Dữ liệu | **Có** |
| `minio` | minio | 1 | Blob khi không dùng R2 | **Có** |
| `n8n` | n8n | 1 | Webhook → Telegram/email/Sheets | Có (DB n8n) |
| `vm`, `vlogs`, `grafana` | observability | 1 | Quan sát | Có |

Nguyên tắc:
- Mọi service không trạng thái scale bằng `docker compose up -d --scale worker-io=4`.
- Trạng thái chỉ nằm ở `postgres`, blob store, profile `chrome-1688`.
- Không publish cổng của `postgres`, `chrome-1688:9222`, `browser-pool`, `minio` ra host.

## 3.3 Topology

| Giai đoạn | Bố trí | Khi nào |
|---|---|---|
| 1 | 1 VPS Singapore (khởi điểm 4 vCPU / 8 GB, tăng khi metric cho thấy cần) chạy mọi service | Mặc định |
| 2 | + **egress node** HK: chỉ chạy `worker-io` (queue `fetch.hk`), `browser-pool`, có thể thêm `chrome-1688`; nối về PG qua WireGuard/Tailscale | Spike cho thấy website/1688 chặn IP SG **[SPIKE]** |
| 3 | + proxy TQ (egress `proxy:<name>`) | Chỉ khi Bên A duyệt (C5) |

Định tuyến egress: `sources.<name>.egress` quyết định job được defer vào queue `fetch.<egress>`. Mỗi egress node chỉ lắng nghe queue của mình. Không đổi code khi thêm node.

## 3.4 Luồng dữ liệu tổng quát

```
UI ─POST /runs─▶ api ─▶ run(queued) + job keyword_wave
keyword_wave ─▶ query × nguồn ─▶ defer discover(source, query)
discover ─▶ raw_hit ─▶ defer fetch(hit) ─▶ evidence (spool) ─▶ defer upload ─▶ R2/MinIO
fetch ─▶ defer extract(evidence) [micro-batch] ─▶ LLM Gateway ─▶ kiểm câu trích ─▶ claim
claim mới ─▶ defer recompute(run) [debounce 30s, jobKey]
recompute ─▶ normalize → dedup → is_new → classify → crosscheck → risk → score ─▶ run_snapshot
snapshot ─▶ run_event (NOTIFY) ─▶ SSE ─▶ UI ;  Notifier ─▶ Telegram / n8n
tất cả query kết thúc ─▶ finalize ─▶ export ─▶ blob ─▶ thông báo
```

## 3.5 Cấu trúc mã nguồn

pnpm workspace, TypeScript ở mọi nơi ([ADR 0013](../adr/0013-nodejs-typescript-backend.md)).

```
apps/
  api/               Fastify: http/ (validate zod, lỗi RFC 9457, đăng ký route), handlers/<tag>.ts, auth/, sse/
  worker/            graphile-worker: tasks/<task>.ts, crontab, định tuyến egress (task `fetch@<egress>`)
  browser-host/      Agent trên mỗi node trình duyệt: sessions, displays, vnc-proxy, preflight
packages/
  core/              Hàm thuần, không I/O: normalize/ extract-rules relevance dedup classify crosscheck risk scoring snapshot export/
  contracts/         Hợp đồng HTTP: schema zod, bảng operation, sinh OpenAPI 3.1
  db/                Pool pg, migrations/NNNN_*.sql (forward-only, có checksum), repository (Kysely)
  sources/           Plugin: serp/dataforseo, website, alibaba1688, manual, amap
  infra/             blob/ (S3, Local), llm/ (gateway, prompts/), http/ (fetcher, ssrf-guard, limiter, circuit), browser/ (pool client, cdp-1688), notify/
web/                 Vite SPA (ADR 0010); kiểu API sinh từ web/src/api/openapi.json
config/defaults/     YAML seed cho config_version; schema zod nằm trong core
eval/                golden set + runner
deploy/              compose.yml, Caddyfile, chrome-1688/, restic/, grafana/
n8n/                 workflow export
```

Mỗi package có `test/` riêng (vitest). Test tích hợp dùng PostgreSQL thật; E2E nằm ở `e2e/`.

`web/src/api/openapi.json` do `pnpm openapi` sinh từ `@sourcinghub/contracts`; `pnpm check` chạy `openapi:check` để chặn lệch hợp đồng.

Quy tắc phụ thuộc: `core` không phụ thuộc package nào khác trong workspace và không làm I/O. `contracts` chỉ phụ thuộc zod. `sources` chỉ dùng interface từ `infra`. `apps/*` ráp mọi thứ. pnpm cô lập dependency nên package chỉ import được thứ đã khai báo trong `package.json` của nó; CI kiểm thêm bằng dependency-cruiser.
