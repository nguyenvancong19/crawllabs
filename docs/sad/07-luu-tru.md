# 07 — Lưu trữ

## 7.1 Mô hình dữ liệu

DDL đầy đủ: [schema.sql](schema.sql). Mô hình **lấy claim làm trung tâm**, giữ nguyên ý tưởng drawio trang 3:
- `supplier` chỉ là kết quả gộp, dựng lại được từ claim;
- mọi giá trị hiển thị truy ngược được về evidence.

```
run ─1:n─ query_log ─1:n─ query_attempt
 │          └─n:n─ raw_hit (qua raw_hit_query)
 │                   └─1:n─ evidence ─n:1─ evidence_blob
 │                             └─1:n─ claim ─n:1─ llm_call
 │                                            │
 ├─1:n─ run_snapshot ─1:n─ supplier_version ─n:n─ claim (supplier_claim)
 │            ├─1:n─ verification   ├─1:n─ risk_flag   └─1:n─ score
 ├─1:n─ human_task          ├─1:n─ export_file       ├─1:n─ run_event
 ├─1:n─ api_usage           └─n:1─ schedule
 └─ config_versions JSONB → config_version (n:1 theo từng kind)

supplier (định danh ổn định qua supplier_key, xuyên các run)
manual_lead, registry_entry, reference_list(_item), app_user, api_key,
provider_secret, rate_bucket, source_health, llm_batch, extract_pending
```

### Nhóm bảng

| Nhóm | Bảng | Ghi chú |
|---|---|---|
| Run & discovery | `run`, `query_log`, `query_attempt`, `raw_hit`, `raw_hit_query` | `query_log`: một dòng cho mỗi (run, nguồn, truy vấn) với trạng thái hiện tại; `query_attempt`: lịch sử từng lần chạy. Hai bảng hợp lại là log discovery (PL01 §11) |
| Bằng chứng | `evidence`, `evidence_blob` | `evidence`: mỗi lần lấy (URL, thời điểm, run, egress); `evidence_blob`: nội dung theo sha256, giữ key blob store |
| Trích xuất | `llm_call`, `llm_batch`, `extract_pending`, `claim` | `claim` bất biến |
| Kết quả | `supplier`, `run_snapshot`, `supplier_version`, `supplier_claim`, `verification`, `risk_flag`, `score` | Kết quả gắn `snapshot_id`; snapshot mới không ghi đè snapshot cũ |
| Nhập tay | `manual_lead`, `registry_entry`, `reference_list`, `reference_list_item` | |
| Người thao tác | `human_task` | Unique partial index: 1 task `open/claimed` cho mỗi `(kind, account)` 1688 |
| Cấu hình | `config_version`, `schedule` | `config_version` bất biến |
| Vận hành | `api_usage`, `rate_bucket`, `source_health`, `run_event`, `export_file` | |
| Bảo mật | `app_user`, `api_key`, `provider_secret`, `refresh_token`, `idempotency_key` | |
| Trình duyệt | `browser_host`, `browser_profile`, `proxy` | Profile = tài khoản site gắn host; proxy lưu mật khẩu mã hóa, chỉ bật khi đã duyệt (`enabled ⇒ approved_at`) |
| Queue | schema `graphile_worker` | Do graphile-worker tạo và quản lý (`graphile-worker --schema-only` khi migrate) |

### Quy ước
- PK `bigint generated always as identity`. Riêng `evidence_blob` dùng `sha256` làm PK.
- Thời gian `timestamptz`, lưu UTC; hiển thị theo `Asia/Ho_Chi_Minh`.
- Enum dùng `text` + `CHECK`, dễ migration hơn `CREATE TYPE`.
- Bảng kết quả (`verification`, `risk_flag`, `score`, `supplier_version`) chỉ insert theo snapshot. Không update.
- Chỉ `run`, `query_log`, `raw_hit.fetch_status`, `human_task`, `evidence_blob.upload_status/shot_status`, `rate_bucket`, `source_health`, `export_file` được update tại chỗ.

### Giữ lại dữ liệu

| Dữ liệu | Thời hạn mặc định | Cấu hình |
|---|---|---|
| Run, query, claim, evidence metadata, snapshot | Vĩnh viễn | — |
| Snapshot trung gian | Giữ 5 snapshot gần nhất + snapshot cuối mỗi run | `retention.snapshots_keep` |
| `run_event` | 30 ngày | `retention.events_days` |
| Job graphile-worker thất bại vĩnh viễn | 14 ngày (job thành công bị xóa ngay khi xong) | `retention.jobs_days` |
| `llm_call.response` | Vĩnh viễn (cần cho tái lập) | — |

## 7.2 Object storage (bằng chứng & file xuất)

### Interface
```ts
export interface BlobStore {
  put(key: string, data: Uint8Array, options: { contentType: string; contentEncoding?: string; metadata?: Record<string, string> }): Promise<void>;
  exists(key: string): Promise<boolean>;
  get(key: string): Promise<Uint8Array>;
  presignGet(key: string, options: { ttlS: number; downloadAs?: string; contentType?: string }): Promise<string>;
  delete(key: string): Promise<void>;
}
```
Hai implementation:
- `S3BlobStore` dùng AWS SDK v3 (`@aws-sdk/client-s3`, `s3-request-presigner`) cho R2, MinIO, AWS S3;
- `LocalBlobStore` cho test.

Chọn bằng env `BLOB_BACKEND`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.

### Bố cục key (content-addressed)
```
evidence/{sha[0:2]}/{sha}/page.html.gz       text/html + Content-Encoding: gzip
evidence/{sha[0:2]}/{sha}/text.txt.gz
evidence/{sha[0:2]}/{sha}/shot.webp          full-page, quality 75, cắt max_height 12000px
evidence/{sha[0:2]}/{sha}/shot-thumb.webp    rộng 480px
evidence/{sha[0:2]}/{sha}/data.json.gz       evidence dạng JSON (AMap, DOM 1688)
uploads/{yyyy}/{mm}/{uuid}.{ext}             file người dùng tải lên (ảnh tra cứu DN, danh sách đối chiếu)
exports/{run_id}/{snapshot_seq}-{ts}.xlsx
exports/{run_id}/{snapshot_seq}-{ts}.csv.zip
```
`sha` = sha256 của HTML gốc (hoặc JSON gốc). Cùng nội dung thì cùng key, không lưu trùng.

### Outbox upload
1. `fetch` ghi file vào spool cục bộ `/data/spool/{sha}/…` (volume), insert `evidence` + `evidence_blob(upload_status='pending')` (bỏ qua blob nếu sha256 đã có).
2. Defer `upload(sha256)` (queue `upload`). Job này `put` từng file (bỏ qua nếu `exists`), xong thì `upload_status='uploaded'` và xóa spool.
3. Lỗi mạng thì retry exponential không giới hạn số lần (tối đa 1 giờ/lần). `upload_sweeper` vớt các bản ghi kẹt.
4. Trong lúc chưa upload xong, API phục vụ evidence từ spool (cùng endpoint).

### Truy cập
- Bucket **private**, không có public URL.
- `GET /api/v1/evidence/{id}/content?kind=shot|thumb|html|text|json`: kiểm quyền rồi trả `302` tới presigned URL (TTL 15 phút). Thêm `&format=json` thì trả `{url, expires_at}` để UI gán thẳng vào `<img src>`. Với `html`, presign kèm `ResponseContentDisposition=attachment` và `ResponseContentType=text/plain`, nên trình duyệt **không render** HTML của bên thứ ba (chống XSS).
- Link trong Excel trỏ vào API, không trỏ presigned, nên không hết hạn.
- Nếu UI cần xem HTML gốc: render trong `<iframe sandbox>` không có `allow-scripts`/`allow-same-origin`, nội dung lấy qua endpoint `?kind=html&view=sandbox`. Endpoint này phục vụ từ origin riêng (`evidence.<domain>`) với header `Content-Security-Policy: sandbox`.

### R2 hay MinIO

| | Cloudflare R2 | MinIO tự host |
|---|---|---|
| Vận hành | Không cần | Tự lo đĩa, nâng cấp, giám sát |
| Bền vững | Cao | Phụ thuộc 1 máy → bắt buộc `mc mirror` sang R2/B2 hằng đêm |
| Chi phí | Theo GB lưu + request, không phí egress | Tiền đĩa VPS |
| Dùng cho | **Production (mặc định)** | Dev/CI; hoặc production nếu Bên A muốn mọi dữ liệu nằm trên máy mình |

Lifecycle: `exports/` xóa sau 180 ngày. `evidence/` giữ vĩnh viễn (đổi qua lifecycle rule của bucket nếu Bên A muốn).

## 7.3 Cấu hình có version

| Kind | File seed | Nội dung |
|---|---|---|
| `keywords` | `keywords.yaml` | Brand + alias TQ, thành phố (tên, mã hành chính, mã vùng), từ loại hình, template, giới hạn |
| `sources` | `sources.yaml` | Bật/tắt nguồn, rate, delay, egress, selector 1688, danh sách domain loại trừ |
| `llm` | `llm.yaml` | ch.06 |
| `classify` | `classify_rules.yaml` | Luật ghi đè phân loại, `near_types` |
| `risk` | `risk_rules.yaml` | ch.05 §5.9 |
| `scoring` | `scoring.yaml` | Trọng số, phạt, kích thước Shortlist |
| `export` | `export_columns.yaml` | Sheet, cột, bật/tắt, thứ tự, nhãn |
| `budget` | `budget.yaml` | Trần chi phí |
| `notify` | `notify.yaml` | Kênh thông báo (Telegram chat id, email, webhook n8n) và loại sự kiện gửi đi |

Mẫu: [config-examples/](config-examples/).

Vòng đời:
1. `POST /configs/{kind}` với body YAML hoặc JSON.
2. Validate bằng schema zod của kind đó. Lỗi thì trả 422 kèm đường dẫn trường lỗi.
3. Lưu `config_version(kind, body, sha256, schema_ver, created_by)` **bất biến**.
4. Đánh dấu `is_active` (mỗi kind một bản active).

`POST /runs` ghim id version active của mọi kind vào `run.config_versions`. Có thể ghi đè từng kind bằng id cụ thể.

`POST /runs/{id}/recompute` với `config_overrides` (chỉ kind `classify|risk|scoring|export`) tạo snapshot mới **không crawl lại**. Đây là cách hiệu chỉnh vòng 1/vòng 2 (HĐ 4.3).

Đồng bộ Git: `make config-export` ghi các version active ra `config/active/*.yaml` để commit; `make config-import` nạp ngược. Bàn giao HĐ 5.1 lấy từ đây.
