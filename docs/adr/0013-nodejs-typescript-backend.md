# 0013 — Backend chuyển sang Node.js + TypeScript

**Trạng thái:** Chấp nhận · **Ngày:** 2026-10-06 · **Thay thế:** [0001](0001-queue-procrastinate.md), [0003](0003-llm-gateway.md) (phần thư viện)

## Bối cảnh
- Nền tảng tuần 1 viết bằng Python (FastAPI, Procrastinate, LiteLLM). Web UI đã là TypeScript (ADR 0010).
- Muốn một ngôn ngữ cho toàn repo để bên tiếp quản chỉ cần một bộ kỹ năng, một lockfile, một bộ lint/test, và dùng chung kiểu dữ liệu API ↔ UI.
- Phần core thuần (chuẩn hóa, dedup, luật, chấm điểm) đều có thư viện tương đương trên Node. Playwright, CDP, proxy WebSocket cho noVNC là hệ sinh thái gốc của Node.
- Chưa có dữ liệu production, nên đổi lúc này rẻ nhất.

## Quyết định
Backend viết bằng **Node.js 22 LTS + TypeScript 5.9 (strict)** trong một pnpm workspace (`apps/*`, `packages/*`, `web`).

Không dùng Next.js cho backend. API, worker, SSE kết nối dài và browser host là tiến trình nền chạy 24/7, không cần SSR. Web vẫn là Vite SPA (ADR 0010).

| Thành phần | Trước (Python) | Sau (Node/TS) |
|---|---|---|
| Workspace | uv, một package `sourcing` | pnpm workspace; ranh giới package chính là quy tắc phụ thuộc |
| API | FastAPI + Pydantic | Fastify 5 + zod 4. Bảng operation trong `@sourcinghub/contracts` vừa định tuyến, vừa validate, vừa sinh OpenAPI 3.1. Cổng `openapi:check` giữ nguyên |
| Queue | Procrastinate | **graphile-worker** trên PostgreSQL (ánh xạ bên dưới) |
| DB | SQLAlchemy Core + Alembic | `pg` + Kysely (query builder có kiểu). Migration SQL forward-only có checksum (`@sourcinghub/db`) |
| LLM | LiteLLM SDK | **Vercel AI SDK** (`ai`, `@ai-sdk/*`, provider OpenAI-compatible) đặt sau `LLMGateway`. Batch API gọi SDK gốc của hãng |
| Chuẩn hóa | phonenumbers, python-stdnum, tldextract, rapidfuzz, opencc | libphonenumber-js (metadata `max`), checksum USCC port từ stdnum (GB 32100-2015), tldts, `fuzz.ts` tương thích rapidfuzz, opencc-js |
| Regex trong cấu hình | google-re2 | re2-wasm: vẫn chạy tuyến tính, chặn ReDoS |
| HTML | selectolax, trafilatura | node-html-parser; @mozilla/readability trên linkedom |
| HTTP | httpx, tenacity, charset-normalizer | undici (pin IP qua `connect.lookup`), retry tự viết, iconv-lite + chardet (GBK/GB18030) |
| Blob | aioboto3 | @aws-sdk/client-s3 + s3-request-presigner |
| Excel | XlsxWriter | exceljs (ghi streaming) |
| Auth | argon2, PyJWT | @node-rs/argon2, jose |
| Quan sát | structlog, prometheus-client | pino (logger của Fastify), prom-client |
| Test | pytest, hypothesis, respx | vitest, fast-check, MSW / undici MockAgent, testcontainers |

### Ánh xạ Procrastinate → graphile-worker

| Nhu cầu (ADR 0001) | Procrastinate | graphile-worker |
|---|---|---|
| Hẹn lịch | `schedule_in/at` | `runAt` |
| Gộp job trùng (debounce) | `queueing_lock` | `jobKey` + `jobKeyMode: "preserve_run_at"` |
| Tuần tự theo khóa | `lock` | `queueName`: các job cùng queue chạy lần lượt |
| Retry | `RetryStrategy` | `maxAttempts` + backoff mũ có sẵn. Backoff riêng (vd. `Retry-After`) làm bằng cách tự hẹn lại (SAD 04 §4.4) |
| Periodic | periodic tasks | crontab có backfill |
| Định tuyến egress | queue `fetch.<egress>` | tên task `fetch@<egress>`: mỗi node chỉ đăng ký task của mình |
| Ghi dữ liệu và đặt job nguyên tử | defer trong transaction | gọi `graphile_worker.add_job()` trong cùng transaction |

Các quyết định khác của ADR 0001 giữ nguyên: một PostgreSQL cho dữ liệu, queue, rate limiter và event; không Redis, không Temporal.

`LLMGateway` của ADR 0003 giữ nguyên: định tuyến theo tác vụ, cache, ngân sách, validate + repair, kiểm câu trích. Chỉ thư viện bên dưới đổi từ LiteLLM sang AI SDK.

## Phương án đã cân nhắc

| Phương án | Ưu | Nhược |
|---|---|---|
| Next.js (route handlers) làm API | Một framework cho cả UI và API | Không hợp tiến trình nền 24/7 (worker, SSE, browser host); không dùng tới SSR/serverless; UI đã là Vite SPA |
| NestJS | Có sẵn cấu trúc, DI | Nặng decorator/DI so với quy mô; Fastify + module thuần là đủ |
| Giữ Python | Đã có nền tảng và test | Hai ngôn ngữ trong repo; kiểu API/UI không dùng chung |
| BullMQ + Redis | Thông lượng cao, có UI | Thêm Redis, trái ADR 0001 |
| pg-boss | Có singleton/debounce, cron | Tuần tự theo khóa phải tạo queue tường minh cho từng khóa (`dom:…`, `run:…`); dùng polling. graphile-worker tạo queue ngầm định và nhận job qua LISTEN/NOTIFY |
| LangChain.js | Nhiều tích hợp | Lớp trừu tượng dày, khó kiểm soát structured output; AI SDK gọn hơn |

## Hệ quả
- (+) Một ngôn ngữ, một lockfile (`pnpm-lock.yaml` có integrity hash), một bộ lint/test. Web sinh kiểu từ OpenAPI do `@sourcinghub/contracts` tạo ra.
- (+) Hành vi core giữ nguyên: mọi test core của bản Python được port sang vitest và pass (cùng điểm 85 của ca mẫu PL01, cùng kết quả dedup, cờ, phân loại), có thêm test biên. Hợp đồng API giữ nguyên 69 path / 80 operation, cùng `operationId` và `x-min-role`.
- (+) Dev DB giữ nguyên schema; chỉ đổi bảng theo dõi migration từ `alembic_version` sang `public.schema_migration`.
- (−) Ít thư viện chuyên cho dữ liệu TQ hơn Python: tách địa chỉ (thay `cpca`) và checksum USCC là code của ta, có test. Không có geocoder SĐT di động; bản Python cũng chưa dùng.
- (−) AI SDK không kèm bảng giá model như LiteLLM. `llm.yaml` phải khai báo `pricing` cho mọi model đang dùng; thiếu giá thì không kích hoạt được config.
- (−) graphile-worker chỉ tự mở khóa job của worker chết sau 4 giờ. Periodic `retry_stalled_jobs` dựa vào heartbeat của worker để mở khóa sớm (SAD 04 §4.7).
- (−) `result_sha256` của snapshot tính theo serialization mới, không so được với hash do bản Python sinh. Chưa có dữ liệu production nên không ảnh hưởng.
