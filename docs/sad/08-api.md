# 08 — API cho web UI

Base path `/api/v1`. OpenAPI 3.1 tại `/api/v1/openapi.json`. Web UI sinh client từ file này (`openapi-typescript` hoặc `orval`).

## 8.1 Quy ước

| Hạng mục | Quy ước |
|---|---|
| Định dạng | JSON UTF-8. Thời gian ISO-8601 UTC |
| Lỗi | RFC 9457 `application/problem+json`: `{type, title, status, detail, instance, errors?[]}` |
| Phân trang | Cursor: `?limit=50&cursor=<opaque>` → `{items, next_cursor, total}` |
| Sắp xếp/lọc | `?sort=-score&status=open`; chỉ trường được khai báo |
| Idempotency | `POST /runs`, `/manual-leads`, `/registry-entries` nhận header `Idempotency-Key` (lưu 24h) |
| Phiên bản | Đổi phá vỡ thì sang `/api/v2` |
| Rate limit API | Theo user: 120 req/phút. `/auth/login` 10 req/phút/IP |

## 8.2 Xác thực & phân quyền

- `POST /auth/login {email, password}` trả `{access_token (JWT, 15'), user}` và set cookie `refresh_token` (`HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`).
- `POST /auth/refresh` (cookie) trả access token mới. Refresh token **xoay vòng**, lưu hash trong DB, dùng lại token cũ thì thu hồi cả chuỗi.
- `POST /auth/logout`, `GET /me`.
- API key (`Authorization: ApiKey <key>`) cho n8n/tích hợp. Mỗi key có scope (`runs:write`, `events:read`…).
- CORS chỉ cho origin của web UI (cấu hình env). Nếu UI và API cùng domain qua Caddy thì không cần CORS.

| Quyền | admin | operator | viewer |
|---|:-:|:-:|:-:|
| Xem run/kết quả/bằng chứng | ✓ | ✓ | ✓ |
| Tạo/hủy run, recompute, tạo export | ✓ | ✓ | |
| Tải file export đã có | ✓ | ✓ | ✓ |
| Lưu trữ run, quản lý người dùng/API key | ✓ | | |
| Human task, nhập lead, tra cứu DN, danh sách đối chiếu | ✓ | ✓ | |
| Sửa cấu hình nghiệp vụ (keywords, scoring, risk, export, classify) | ✓ | ✓ | |
| Sửa `sources`, `llm`, `budget`, khóa API, người dùng, lịch | ✓ | | |
| Profile trình duyệt: tạo/sửa/bật/tắt, proxy, host | ✓ | | |
| Profile trình duyệt: mở phiên đăng nhập, kiểm phiên | ✓ | ✓ | |

## 8.3 Endpoint

### Run
| Method | Path | Mô tả |
|---|---|---|
| POST | `/runs` | `{brand_keys[], city_key, supplier_types[], criteria?, extra_keywords[]?, mode: realtime\|batch, sources?[], config_overrides?{kind: version_id}}` → `201 RunDetail`. Giá trị hợp lệ của `brand_keys`, `city_key`, `supplier_types`, `sources` lấy từ `GET /meta` |
| GET | `/runs` | Lọc `status`, `brand`, `city`, `created_by`, `has_open_human_task`, `include_archived`, khoảng thời gian → `RunListItem[]` |
| GET | `/runs/{id}` | `RunDetail` |
| POST | `/runs/{id}/cancel` | |
| POST | `/runs/{id}/archive` | Admin. Đặt `archived_at`; ẩn khỏi danh sách mặc định. Không có xóa cứng |
| POST | `/runs/{id}/recompute` | `{config_overrides}` → `202 {recompute_request_id}`. Snapshot tạo ra mang cùng `request_id`, UI khớp được qua SSE |
| POST | `/runs/{id}/retry-blocked` | Đưa query `blocked`/`error` vào lại hàng đợi (vd. sau khi bật egress HK) |
| GET | `/runs/{id}/queries` | Log discovery: lọc `source`, `status`; mỗi dòng kèm `attempts[]` khi `?expand=attempts` |
| GET | `/runs/{id}/snapshots` | `{seq, trigger, request_id?, is_final, created_at, counts}[]` |

```jsonc
// RunListItem
{ "id": 12, "label": "Estée Lauder, Lancôme · Quảng Châu · #12", "status": "partial", "has_open_human_task": true, "archived_at": null,
  "brand_keys": ["estee_lauder","lancome"], "city_key": "guangzhou", "supplier_types": ["wholesaler"],
  "mode": "realtime", "created_at": "…", "started_at": "…", "finished_at": null,
  "progress": { "queries": {"total": 90, "ok": 61, "error": 2, "blocked": 3, "waiting": 6, "pending": 18},
                "suppliers": 57, "shortlist": 22, "snapshot_seq": 4, "cost_usd": 0.84 } }
// RunDetail = RunListItem + { config_versions, sources[], criteria, extra_keywords[], failure_reason?, reference_list_id }
```

### Kết quả
| Method | Path | Mô tả |
|---|---|---|
| GET | `/runs/{id}/suppliers` | `?list=short\|long&snapshot=latest\|<seq>&type=&flag_level=&is_new=&verification=&q=&sort=-score` → `SupplierListItem[]` |
| GET | `/runs/{id}/suppliers/{supplier_id}` | `?snapshot=` → `SupplierDetail` |
| GET | `/suppliers/{id}/history` | Supplier qua các run (nhờ `supplier_key`) |
| GET | `/evidence/{id}` | Metadata: `{id, source_type, url, final_url, fetched_at, http_status, render_mode, has_shot, upload_status}` |
| GET | `/evidence/{id}/content` | `?kind=shot\|thumb\|html\|text\|json` → 302 presigned. `&format=json` → `{url, expires_at}` (cho `<img>`). `kind=html&view=sandbox` chỉ phục vụ trên origin `evidence.<domain>` với `Content-Security-Policy: sandbox`. Nhận JWT **hoặc** `?token=` ký (link Excel chế độ `signed`) |

```jsonc
// SupplierListItem — đủ cho bảng Shortlist/Longlist, không cần gọi thêm
{ "supplier_id": 42, "supplier_key": "uscc:91440101…", "shortlist_rank": 1, "in_shortlist": true,
  "name": "广州某某贸易有限公司", "legal_name": "…", "uscc": "…", "is_new": true,
  "supplier_type": "trading", "type_reason": "…",
  "score_total": 78.5, "dedup_conflict": false,
  "risk_summary": {"critical": 0, "warning": 1, "note": 2},
  "verification": {"legal_name": "cross_checked", "phone": "unverified", "address": "cross_checked", "uscc": "unverified"},
  "phones": ["+86 20 …"], "wechat_ids": [], "address": "…", "website": "…",
  "brands": ["estee_lauder"], "source_count": 3, "thumb_evidence_id": 991 }
// SupplierDetail = SupplierListItem + {
//   canonical: {...mọi trường đã thu thập, gồm "1688": {...}},
//   verification_detail: {field: {status, value, source_groups[], claim_ids[]}},
//   risk_flags: [{rule_id, level, message, claim_id?, evidence_id?, url?, quote?, computed?}],
//   score: {total, breakdown: {criterion: {weight, s, points, reason, claim_ids[]}}, penalty},
//   claims: [{id, field, raw_value, norm_value, quote, source_type, source_group, evidence_id, url, collected_at}],
//   registry_entry?: {...}, open_registry_task_id? }
```

### Export
| Method | Path | Mô tả |
|---|---|---|
| POST | `/runs/{id}/exports` | `{format: xlsx\|csv, snapshot?: seq, export_config_version?, link_mode?: ui\|signed}` → `202 {export_id}` |
| GET | `/runs/{id}/exports` | `{export_id, format, snapshot_seq, status, link_mode, created_at, created_by, download_url?}[]`. Lấy lại file khi lỡ sự kiện SSE |
| GET | `/exports/{id}` | `{status, download_url?, error?}` |

### Người thao tác
| Method | Path | Mô tả |
|---|---|---|
| GET | `/human-tasks` | Lọc `status`, `kind`, `run_id`, `browser_profile_id` → `{id, kind, status, run_id?, run_label?, browser_profile_id?, browser_profile_label?, supplier_id?, supplier_name?, reason, expires_at, claimed_by?, claimed_at?, created_at}[]` |
| POST | `/human-tasks/{id}/claim` | `login_1688`/`captcha` → `{vnc_url: "/vnc/<host>/<profile_id>", vnc_token, browser_profile_id, token_expires_at, task_expires_at}`. `registry_lookup` → `{supplier_id, name, legal_name?, uscc?, phones[], address?, source_urls[], lookup_links{qichacha, tianyancha, gsxt}}` (link tìm sẵn theo tên). Đã có người nhận → `409 {code: "ALREADY_CLAIMED", claimed_by_name}` |
| POST | `/human-tasks/{id}/release` | Trả task về `open` |
| POST | `/human-tasks/{id}/resolve` | 1688: kiểm phiên → `200` hoặc `409 {code: "STILL_ON_LOGIN_PAGE"\|"CAPTCHA_DETECTED"\|"SESSION_NOT_CONFIRMED", detail, action: "keep_open"}`. `registry_lookup`: body là registry entry |

### Nhập tay
| Method | Path | Mô tả |
|---|---|---|
| POST | `/manual-leads` | `{run_id, platform: red\|douyin\|wechat\|other, url?, account_id?, display_name?, note?}`. `run_id` **bắt buộc**. Thêm vào run đã kết thúc thì hệ thống tự xử lý lead và recompute (snapshot mới) |
| POST | `/registry-entries` | `{supplier_id, found, uscc?, legal_name?, reg_status?, founded_date?, business_scope?, registered_address?, source_site, attachment_upload_id?}`. `found=true` bắt buộc có USCC hợp lệ (checksum) |
| POST | `/uploads` | multipart → `{upload_id}` (ảnh/tệp đính kèm, ≤ 10 MB) |
| POST | `/reference-lists` | multipart CSV/XLSX (≤ 20 000 dòng, xử lý đồng bộ) → `{list_id, item_count, skipped_rows[{row, reason}]}`; `activate: bool` |
| GET | `/reference-lists` | |
| GET | `/reference-lists/{id}/items` | Phân trang cursor |
| POST | `/reference-lists/{id}/activate` | |
| GET | `/manual-leads` | `?run_id=` |

### Cấu hình
| Method | Path | Mô tả |
|---|---|---|
| GET | `/configs` | Version active của mọi kind |
| GET | `/configs/{kind}/versions` | |
| GET | `/configs/{kind}/versions/{id}` | `?format=yaml\|json` |
| POST | `/configs/{kind}/validate` | Không lưu → `{valid, errors?: [{path, message}], diff?: JSON Patch (RFC 6902) so với active}` |
| POST | `/configs/{kind}` | Body `application/json` (object) hoặc `application/yaml` (text); `?activate=true\|false`. Lưu JSON chuẩn hóa → `201 {id, sha256, is_active, diff}` |
| POST | `/configs/{kind}/versions/{id}/activate` | |
| GET | `/configs/{kind}/schema` | JSON Schema (có `title`/`description` tiếng Việt), để UI dựng form tự động |

### Metadata cho UI
| Method | Path | Mô tả |
|---|---|---|
| GET | `/meta` | `?lang=vi` → danh mục và nhãn hiển thị, một nguồn duy nhất cho UI: `brands[{key, name_cn, name_en}]`, `cities[]`, `supplier_types[]`, `sources[{key, label, enabled, requires_account}]`, và nhãn tiếng Việt cho mọi enum: `run_status`, `query_status`, `reason_code`, `verification_status`, `risk_rule{id: {label, level, description}}`, `human_task_kind`, `currency{usd_to_vnd}` |

### Người dùng & API key (admin)
| Method | Path | Mô tả |
|---|---|---|
| GET/POST | `/users` | `{email, password, role}` |
| PATCH | `/users/{id}` | `{role?, is_active?, password?}` |
| GET/POST | `/api-keys` | Tạo trả key **một lần duy nhất**; `{label, scopes[], expires_at?}` |
| DELETE | `/api-keys/{id}` | Thu hồi |

### Trình duyệt & tài khoản (profile, proxy, host)
| Method | Path | Mô tả |
|---|---|---|
| GET/POST | `/browser-profiles` | List (lọc `site`, `status`, `host_id`) / tạo (admin): `{site, label, account_label, host_id, locale?, timezone?, limits?}`. **Không có trường vân tay** |
| GET/PATCH | `/browser-profiles/{id}` | Sửa (admin): `label, limits, proxy_id (phải đã duyệt → nếu không 422), host_id (chỉ khi stopped)` |
| POST | `/browser-profiles/{id}/{start\|stop\|check-session\|enable\|disable\|backup}` | `check-session` trả `202`, kết quả qua SSE |
| POST | `/browser-profiles/{id}/login-session` | Operator: tạo/nhận human_task login của profile → giống `claim` |
| GET | `/browser-profiles/{id}/cookies/summary` | Chỉ số lượng theo domain, không có giá trị |
| GET | `/browser-profiles/concurrency` | Profile nào đang chạy run/query nào |
| GET/POST | `/proxies` (admin) | List trả URL đã che mật khẩu; `POST /proxies/bulk` nhận nhiều dòng → `{added, errors[{line, reason}]}` |
| PATCH/DELETE | `/proxies/{id}` | |
| POST | `/proxies/{id}/probe` | `202`, kết quả SSE `proxy.probe_result` |
| POST | `/proxies/{id}/approve` | `{approval_ref}` (email/Zalo của Bên A, HĐ 6.4, 15.2) → `enabled=true` |
| POST | `/proxies/{id}/revoke` | `enabled=false`; profile đang dùng chuyển `needs_login` khi dừng |
| GET/PATCH | `/browser-hosts`, `/browser-hosts/{id}` | Xem, sửa `capacity`. Đăng ký host bằng CLI `sourcing hosts add` |

### LLM, chi phí, lịch, hệ thống
| Method | Path | Mô tả |
|---|---|---|
| GET | `/llm/providers` | Provider + đã có key hay chưa (không trả key) |
| PUT | `/llm/providers/{name}/secret` | `{api_key}` (admin) |
| POST | `/llm/test` | `{provider, model}` → gọi thử, trả latency |
| GET | `/usage` | `?from&to&group_by=day\|month\|run\|service&run_id&service` → `{rows[{bucket, run_id?, service, units, unit_kind, cost_usd, cost_vnd}], totals, budget{scope, limit_usd, used_usd, reserved_usd}[]}`. Tỷ giá VND lấy từ cấu hình |
| GET/POST/PATCH/DELETE | `/schedules` | Item: `{id, label, cron, timezone, input, enabled, last_run_at, next_run_at}` |
| POST | `/schedules/validate` | `{cron, timezone}` → `{valid, next_runs[5]}` để UI xem trước |
| GET | `/sources/health` | `{key, label, state, consecutive_failures, opened_at?, open_until?, last_reason?}[]` |
| GET | `/health` | Liveness (không auth) |
| GET | `/ready` | DB, blob, queue, chrome-1688 (không auth, chỉ trả up/down) |

Danh sách timezone: UI dùng `Intl.supportedValuesOf('timeZone')`; API validate bằng `zoneinfo`.

> **Ghi chú triển khai (Bước 7, 2026-10-12).**
> - **Tài khoản:** tạo admin đầu tiên bằng `make admin ARGS="user create --email … --role admin"` (hoặc `make local-ui`, tự hỏi). Mật khẩu băm argon2id.
> - **Token:** access token là JWT HS256 (`JWT_SECRET`). Quyền đọc lại từ DB ở mỗi request, nên khóa tài khoản hoặc đổi quyền có hiệu lực ngay. Refresh token xoay vòng trong cùng "family"; dùng lại token cũ thì thu hồi cả family.
> - **Bổ sung hợp đồng:** `GET /sources/credentials` và `PUT /sources/{source}/credentials` `{login, password}` (admin) để nhập tài khoản DataForSEO trên web. Giá trị chỉ ghi, không bao giờ trả lại.
> - **`/evidence/{id}/content`:**
>   - `kind=shot|thumb`: trả presigned URL (302, hoặc `format=json`).
>   - `kind=text|html|json`: API tự trả nội dung. `format=json` trả URL tương đối kèm token 10 phút, để `<iframe>`/`fetch` dùng được không cần header.
>   - HTML chỉ phục vụ với `view=sandbox` + `Content-Security-Policy: sandbox; default-src 'none'`, nếu không thì trả dạng text tải xuống.
>   - Link `signed` trong Excel ký thêm `kind` và kiểm `export_file` còn hiệu lực.
> - **Cấu hình:** `sources`, `llm`, `budget`, `notify` chỉ admin sửa được. Bản seed chưa ai sửa tự theo file mặc định mới của repo; bản đã có người lưu thì không bao giờ bị ghi đè.
> - **Recompute với `config_overrides`:** ghim lại version cho run, các snapshot sau dùng version mới.
> - **Chưa làm (để bước sau, vẫn trả 501):**
>   - human task claim/resolve, browser profile, proxy, host, VNC (Bước 7b–9);
>   - manual lead, registry, upload, reference list (Bước 10);
>   - schedule (Bước 12).

## 8.4 Realtime (SSE)

- `GET /runs/{id}/events` và `GET /events` (toàn cục, theo quyền).
- Auth: bearer qua header (thư viện fetch-event-source) hoặc `?ticket=` (ticket 60s, dùng 1 lần, lấy từ `POST /events/ticket`), vì `EventSource` gốc không gửi header được.
- Mỗi sự kiện có `id` = `run_event.id`. Client gửi header `Last-Event-ID` **hoặc** query `?last_event_id=` (cho chế độ ticket) để nhận bù (giữ 30 ngày).
- Heartbeat `: ping` mỗi 20s. Caddy cấu hình `flush_interval -1` cho route SSE.
- Kết nối lại: quá 45s không nhận sự kiện/heartbeat thì đóng và nối lại. Backoff 1s → 2s → 5s → tối đa 30s. Luôn gửi `Last-Event-ID`. Server gửi `retry: 3000`.

| Sự kiện | Payload |
|---|---|
| `run.status_changed` | `{run_id, status, progress, failure_reason?}` |
| `run.progress` | `{run_id, progress}` (throttle ≤ 1/2s) |
| `query.updated` | `{run_id, query_log_id, source, status, reason_code, result_count}` (trên `/events` toàn cục chỉ khi có `?run_id=`) |
| `run.snapshot_updated` | `{run_id, seq, trigger, request_id?, counts{suppliers, shortlist, new, critical}}` |
| `human_task.opened\|claimed\|released\|resolved\|expired` | `{task_id, kind, run_id?, browser_profile_id?, supplier_id?, expires_at}` |
| `profile.status_changed\|session_checked\|lease_changed` | `{profile_id, status, run_id?, query_log_id?, checked_at?}` (lease_changed throttle ≤ 1/2s) |
| `proxy.probe_result` | `{proxy_id, status, exit_ip?, country?, latency_ms?, error?}` |
| `host.status_changed` | `{host_id, status, running, capacity}` |
| `source.degraded\|recovered` | `{key, state, open_until?, reason}` |
| `export.ready\|failed` | `{export_id, run_id, download_url?, error?}` |
| `budget.warning\|exceeded` | `{scope: run\|month, service, used_usd, limit_usd}` |

Triển khai: job insert `run_event`; trigger `run_event_notify` gọi `pg_notify('run_events', id)` trong cùng transaction. API `LISTEN run_events` (1 kết nối riêng mỗi instance, tính vào `max_connections`) và đẩy cho client đang mở.

## 8.5 noVNC trong web UI

> **Triển khai (Bước 9, 2026-10-12):**
> - API làm cổng VNC: `GET /vnc/<host>/<profile_id>?token=` → WebSocket → agent. Token dùng 1 lần, gắn với việc mà người đó đã nhận. Khi "Đã xong" hoặc "Trả lại", API đóng các màn hình đang mở.
> - "Đã xong" **kiểm phiên thật** (mở trang `session_check_url` trong profile). Chưa đăng nhập thì trả 409 `STILL_ON_LOGIN_PAGE` / `CAPTCHA_DETECTED` kèm `action: keep_open`.
> - Thêm `GET /human-tasks/{id}`. `VncClaim.task_id` và `HumanTaskItem.claimed_by_user_id` giúp UI tự nhận ra việc của mình.

- Caddy route `/vnc/<host>/*` (một khối tĩnh cho mỗi browser host) với `forward_auth` gọi `GET /api/v1/vnc/authorize?token=…`. API trả header `X-VNC-Grant` (ký HMAC, gắn `browser_profile_id`, hết hạn 60s); agent của host kiểm grant rồi nối WebSocket tới websockify của **đúng profile**. Token gắn `human_task`, dùng 1 lần cho handshake, TTL 15 phút. Mật khẩu VNC do agent chèn (UI không cần biết).
- Cấu hình Caddy cho route SSE: `flush_interval -1`; route `/vnc/*` và SSE không đặt `response_header_timeout`.
- UI nhúng bằng thư viện `@novnc/novnc` (RFB) với `scaleViewport = true`, nên màn hình 1688 co theo khung trên laptop nhỏ, không có thanh cuộn ngang. Độ phân giải Xvfb cấu hình theo tài khoản (mặc định 1280×800).
- Gợi ý UI: nút **Đã xong** và hướng dẫn tiếng Việt nằm **ngoài** khung VNC, dùng được bằng bàn phím. Khung có `title` mô tả. Đồng hồ hết hạn dùng vùng `aria-live="polite"`, cập nhật mỗi phút. Màn hình < 1024px hiện khuyến cáo dùng máy tính.

## 8.6 Thông báo & n8n

`Notifier` gửi theo `notify.yaml`:
- Telegram: tin + link UI, gồm `human_task.opened`, `run.completed`, `source.degraded`, `budget.*`, alert hạ tầng.
- Email: tùy chọn.
- Webhook: POST JSON ký HMAC-SHA256 (`X-Signature`) tới n8n.

n8n workflow bàn giao: nhận webhook, định tuyến Telegram/email/Google Sheets. n8n gọi lại API bằng API key nếu cần.
