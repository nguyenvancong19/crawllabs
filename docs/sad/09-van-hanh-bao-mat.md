# 09 — Vận hành 24/7 & Bảo mật

## 9.1 Triển khai

| Hạng mục | Thiết kế |
|---|---|
| Máy chủ | Ubuntu 24.04 LTS, Docker Engine + Compose v2. Khởi điểm 4 vCPU / 8 GB / 160 GB SSD tại Singapore. Tăng khi metric cho thấy cần (§9.3) |
| Khởi động | `docker compose --profile core --profile browser1688 up -d`. Biến môi trường trong `.env` (chmod 600) |
| Thứ tự | `postgres` healthy → `migrate` (one-shot, idempotent: `pnpm --filter @sourcinghub/db migrate` + `graphile-worker --schema-only`) → `api`, worker, `scheduler` |
| Image | Build bằng GitHub Actions, đẩy lên GHCR **tài khoản Bên A**, tag theo git sha. VPS chỉ `pull`, pin theo digest trong `compose.lock.yml` |
| Cập nhật | `make deploy SHA=<sha>`: pull → `migrate` → `up -d` (rolling cho api/worker). Worker nhận SIGTERM thì hoàn tất job đang chạy (graceful 60s) |
| Rollback | Deploy sha cũ. Migration tuân thủ expand → migrate → contract, nên bản cũ vẫn chạy được trên schema mới |
| Mạng | Mạng `edge` và `internal`. Chỉ `caddy` publish 80/443 |

### Healthcheck
| Service | Kiểm |
|---|---|
| postgres | `pg_isready` |
| api | `GET /health` |
| worker-* | File heartbeat do worker ghi mỗi 15s; healthcheck kiểm mtime < 60s |
| scheduler | Như worker + kiểm periodic chạy lần cuối |
| browser-pool | Kết nối ws thử |
| chrome-1688 | `GET :9222/json/version` + `:6080` |
| minio | `/minio/health/live` |

Image `browser-host` và worker render cài `fonts-noto-cjk` để ảnh bằng chứng trang Trung Quốc hiển thị đúng chữ; Chromium chạy user không phải root, sandbox bật (seccomp profile, không dùng `--no-sandbox`).

Tất cả service đặt `restart: unless-stopped`, giới hạn `mem_limit`/`cpus` để một service rò bộ nhớ không kéo sập máy. Chrome-1688 và browser-pool có `shm_size: 1gb`.

## 9.2 Giám sát & cảnh báo

Profile `observability`: VictoriaMetrics (scrape `/metrics` của api/worker + node-exporter + postgres-exporter), VictoriaLogs (nhận log Docker), Grafana. Lỗi ứng dụng gửi Sentry (cloud) hoặc GlitchTip (self-host).

Metric chính:
- `jobs{queue,status}`, `job_duration_seconds{task}`, `queue_lag_seconds{queue}`
- `queries_total{source,status,reason}`, `fetch_total{egress,status}`, `circuit_state{key}`
- `llm_*` (ch.06), `serp_tasks_total`, `cost_usd_total{service}`
- `evidence_upload_pending`, `blob_put_errors_total`
- `human_tasks_open{kind}`, `run_first_snapshot_seconds`
- Node: CPU, RAM, đĩa, PG connections, PG size

Cảnh báo (Grafana alerting → Telegram; một số do `scheduler` gửi thẳng để không phụ thuộc Grafana):

| Cảnh báo | Điều kiện | Kênh |
|---|---|---|
| Service down | healthcheck fail > 2 phút | Grafana + UptimeRobot (ngoài) |
| Scheduler chết | healthchecks.io không nhận ping 15 phút | healthchecks.io → Telegram |
| Queue tồn | `queue_lag_seconds{queue="fetch.*"} > 1800`; `{queue="pipeline"} > 600` (đường găng ra kết quả); `{queue="llm"} > 1800`; `{queue="llm_batch_poll"} > 3600` | Grafana |
| Run treo | Run `running`/`partial` không có `run_event` mới trong 60 phút và không có human task mở | scheduler |
| Upload kẹt | `evidence_upload_pending > 500` trong 30 phút | Grafana |
| Nguồn suy giảm | circuit `open` | Notifier |
| 1688 cần người | `human_task.opened` | Notifier (vận hành, không phải sự cố) |
| Ngân sách | 80% / 100% | Notifier |
| Đĩa | > 80% | scheduler |
| Backup | restic exit ≠ 0 hoặc không ping 26h | healthchecks.io |

## 9.3 Năng lực & mở rộng

| Tín hiệu | Hành động |
|---|---|
| `queue_lag` của `fetch`/`llm` cao kéo dài trong khi rate limit chưa chạm | Tăng replica `worker-io`/`worker-llm` |
| Job `render` chờ lâu, CPU browser-pool cao | Tăng replica `browser-pool`, tăng vCPU |
| RAM > 80% | Tăng RAM VPS; giảm `concurrency` |
| Website TQ `blocked`/`TIMEOUT` tỷ lệ cao từ SG | Thêm egress node HK (ch.03 §3.3) |
| PG > 70% đĩa hoặc chậm | Tăng đĩa; `VACUUM`/partition `query_log`, `run_event` theo tháng |

Giới hạn tốc độ nằm ở **nguồn** (rate limit), không ở máy. Tăng worker không làm gọi nguồn nhanh hơn mức cấu hình.

## 9.4 Backup & khôi phục

| Dữ liệu | Cách | Tần suất | Giữ |
|---|---|---|---|
| PostgreSQL (`sourcing`, `n8n`) | `pg_dump -Fc` → restic → R2/B2 (bucket backup riêng, khóa riêng) | Hằng đêm 02:00 ICT | 7 ngày, 4 tuần, 6 tháng |
| Blob R2 | Durable sẵn; tùy chọn bật object versioning | — | — |
| Blob MinIO | `mc mirror --overwrite` → R2/B2 | Hằng đêm | Theo lifecycle đích |
| Profile chrome-1688 | Không backup (đăng nhập lại được) | — | — |
| `.env`, Caddyfile | Trong kho bí mật của Bên A (không vào Git) | Khi đổi | — |

Restore (RTO mục tiêu < 2h): dựng VPS mới → cài Docker → lấy `.env` → `restic restore` → `pg_restore` → `compose up`. Quy trình ghi trong runbook và **diễn tập 1 lần trước bàn giao** (NFR-07).

## 9.5 Bảo mật

### Hạ tầng
- `ufw`: chỉ mở 22, 80, 443. SSH key-only, tắt root login, `fail2ban`. `unattended-upgrades` cho bản vá bảo mật.
- Không publish cổng PG, CDP 9222, VNC 5900/6080, browser-pool, MinIO.
- n8n editor sau Caddy `basic_auth` + auth của n8n.
- Header Caddy: HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` (noVNC dùng RFB qua WebSocket, không cần iframe), `Permissions-Policy`. CSP của app: `frame-src https://evidence.<domain>` (iframe sandbox bằng chứng), `img-src 'self' data: https://<blob-host>`, `connect-src 'self' wss://<domain>`.

### Ứng dụng
| Rủi ro | Biện pháp |
|---|---|
| SSRF qua URL crawl | SSRF guard ch.05 §5.2: IPv4 + IPv6 (gồm IPv4-mapped), kiểm ở mỗi redirect, pin IP chống DNS rebinding |
| XSS từ HTML crawl | Không render inline; sandbox origin riêng (ch.07 §7.2) |
| Formula injection trong Excel/CSV | Escape `= + - @` đầu ô |
| Injection SQL | Kysely / `pg` với tham số `$n`; không ghép chuỗi SQL |
| Prompt injection từ trang crawl | LLM không có công cụ/quyền; output qua schema + kiểm câu trích; nội dung trang đặt trong khối phân tách rõ |
| Lạm dụng API | Auth bắt buộc (trừ `/health`, `/ready`), RBAC, rate limit, Idempotency-Key |
| Lộ khóa API | `provider_secret` AES-GCM; KEK chỉ ở env; log lọc trường nhạy cảm; không trả plaintext |
| Chiếm phiên noVNC | Token 1 lần gắn task; mật khẩu VNC; chỉ operator+ |
| Upload độc hại | Giới hạn loại (`csv, xlsx, png, jpg, webp, pdf`) và kích thước (10 MB); kiểm magic bytes; lưu blob, không thực thi |
| Webhook giả | Webhook ra (n8n) ký HMAC-SHA256. **Pingback DataForSEO chỉ là tín hiệu**: hệ thống không tin payload, mà gọi lại `task_get` bằng credential của mình để lấy kết quả. Path pingback dùng id ngẫu nhiên theo task (không phải bí mật dùng chung); Caddy lọc query string khỏi access log |
| Supply-chain | `pnpm-lock.yaml` có integrity hash, `pnpm install --frozen-lockfile`; image pin digest; Renovate; `pnpm audit` + `trivy` trong CI |

### Tuân thủ HĐ
- Không có cơ chế giải CAPTCHA tự động hay dịch vụ giải CAPTCHA (HĐ 9.4). Code review chặn mọi thư viện kiểu `stealth`/solver.
- Mọi tài khoản dịch vụ đứng tên Bên A. Bàn giao danh sách + thu hồi quyền của Bên B (HĐ 5.2).
- Bật hạn mức chi tiêu trên console DataForSEO và nhà cung cấp LLM, ngoài budget trong hệ thống (PL03 #12).

## 9.6 Runbook (mục lục, viết chi tiết ở `docs/runbook.md`)
1. Khởi động / dừng / cập nhật / rollback
2. Thêm worker, thêm egress node HK
3. Thêm tài khoản 1688 (chrome-1688 thứ hai)
4. Xử lý: nguồn bị chặn, circuit open, queue tồn, upload kẹt, đĩa đầy, PG chậm
5. Đổi nhà cung cấp/model LLM; nhập khóa API; đổi budget
6. Backup kiểm tra, restore, diễn tập
7. Xoay vòng bí mật:
   - **JWT**: hai khóa `JWT_SECRET` + `JWT_SECRET_PREV`. Validator thử khóa mới rồi tới khóa cũ, có `kid` trong header. Xoay = chuyển khóa cũ sang `PREV`, đặt khóa mới, sau 1 TTL refresh thì bỏ `PREV`. Không đăng xuất hàng loạt.
   - **KEK** (`provider_secret`): thêm KEK mới với `key_version` tăng, job mã hóa lại toàn bộ, gỡ KEK cũ.
   - **Khóa S3**: tạo khóa mới trên R2/MinIO, cập nhật `.env`, restart worker/api, thu hồi khóa cũ.
   - **Mật khẩu VNC**: biến `VNC_PASSWORD` trong `.env`, rồi `docker compose restart chrome-1688`. Profile và phiên 1688 giữ nguyên; kiểm `:9222/json/version`.
8. Bàn giao & thu hồi quyền
