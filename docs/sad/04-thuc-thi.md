# 04 — Mô hình thực thi

Hệ thống chạy theo **lô (run)**, mỗi lô chia thành **đợt (wave)**, mỗi đợt gồm nhiều **job** nhỏ trên hàng đợi. Ba nguyên tắc:
- Job ngắn và làm lại được an toàn.
- Job không bao giờ `sleep` chờ tài nguyên: thiếu thì **tự hẹn lịch lại**.
- Có claim là có kết quả tạm thời.

## 4.1 Trạng thái Run

```
draft ─▶ queued ─▶ running ─▶ partial ─┬─▶ completed
                     │           │      ├─▶ completed_with_pending
                     │           ▼      └─▶ failed
                     │     waiting_human (cờ phụ, không chặn)
                     └──────────────────────▶ cancelled (từ mọi trạng thái chưa kết thúc)
```

| Trạng thái | Điều kiện vào |
|---|---|
| `queued` | API tạo run, ghim `config_versions` |
| `running` | Job `keyword_wave` bắt đầu |
| `partial` | Snapshot đầu tiên có ≥ 1 supplier |
| `waiting_human` | Thuộc tính `has_open_human_task=true` hiển thị song song, không phải trạng thái độc lập. Các nguồn khác vẫn chạy |
| `completed` | Mọi query ở trạng thái kết thúc, không còn human task mở, snapshot cuối + export xong |
| `completed_with_pending` | Như trên nhưng có query `blocked`/`waiting_human` hết hạn hoặc `skipped(budget)` |
| `failed` | Lỗi không phục hồi ở bước bắt buộc (vd. không sinh được từ khóa, DB lỗi kéo dài) |
| `cancelled` | Người dùng hủy |

`run.progress` (JSONB) cập nhật sau mỗi job: `{queries: {total, ok, error, blocked, waiting, pending}, hits, evidence, claims, suppliers, shortlist, snapshot_seq, cost_usd}`.

## 4.2 Trạng thái Query (`query_log`)

```
pending ─▶ scheduled ─▶ running ─┬─▶ ok
   ▲            ▲                ├─▶ error ──(attempts < max)──▶ scheduled
   │            └──(thiếu token/ ├─▶ blocked        (không retry tự động)
   │               circuit open) ├─▶ waiting_human ──(resolve)──▶ scheduled
   │                             └─▶ skipped        (budget / nguồn tắt / run hủy)
```

Mỗi lần chuyển trạng thái ghi: `status`, `reason` (mã chuẩn + mô tả), `attempts`, `result_count`, `ran_at`, `next_attempt_at`, `egress`. Đây chính là log discovery của PL01 §11.

Mã lý do chuẩn: `HTTP_4XX`, `HTTP_5XX`, `TIMEOUT`, `DNS`, `TLS`, `RATE_LIMITED`, `CAPTCHA`, `LOGIN_REQUIRED`, `ROBOTS_DISALLOW`, `BUDGET_EXCEEDED`, `CIRCUIT_OPEN`, `PROVIDER_ERROR`, `CANCELLED`, `HUMAN_TIMEOUT`, `AMBIGUOUS_SUBMIT`, `BLOCKED_DESTINATION` (URL trỏ tới địa chỉ không công khai, SSRF guard chặn).

## 4.3 Waves

Cột *Queue* là nhóm worker: worker chỉ đăng ký các task thuộc nhóm của nó (vd. node egress HK chỉ đăng ký `fetch@hk`). `queueName` của graphile-worker trong cột *Ghi chú* là khóa tuần tự hóa.

| Wave | Job | Queue | Đầu vào → đầu ra | Ghi chú |
|---|---|---|---|---|
| W0 | `keyword_wave(run_id)` | `pipeline` | input + config → `query_log` (đóng băng) | Template × biến thể LLM; dedup truy vấn theo `text_sha256` |
| W1 | `discover(run_id, query_log_id)` | `serp` / `src_1688.*` / `fetch.*` (AMap) | query → `raw_hit` | Fan-out theo (nguồn, query) |
| W1' | `serp_poll(task_ids)` | `serp` | DataForSEO standard: lấy kết quả sau pingback hoặc poll | |
| W2 | `fetch(run_id, raw_hit_id)` | `fetch.<egress>` | URL → `evidence` (spool) + trang phụ | `queueName=dom:{domain}`; rate theo domain |
| W2' | `upload(evidence_id)` | `upload` | spool → blob | Outbox, retry vô hạn có backoff |
| W3 | `extract_flush(run_id)` | `llm` | evidence → `claim` | Micro-batch: N=8 trang hoặc chờ 20s; `fetch` defer với `jobKey=extract:{run_id}` |
| W3' | `llm_batch_poll()` | `llm_batch_poll` | Batch API → `llm_call` → claim | Chỉ ở chế độ `batch` |
| W4 | `recompute(run_id)` | `pipeline` | claim → `run_snapshot` | Debounce, `queueName=run:{id}` |
| W5 | `finalize(run_id)` | `pipeline` | snapshot cuối → export + thông báo | Do `recompute` kích hoạt khi mọi query đã kết thúc |

Các wave **chồng lên nhau**: hit đầu tiên của W1 lập tức sinh job W2, không chờ W1 xong toàn bộ.

### Debounce recompute
```ts
export async function requestRecompute(tx: Tx, runId: number): Promise<void> {
  await addJob(tx, "recompute", { runId }, {
    jobKey: `recompute:${runId}`,       // chỉ 1 job chờ cho mỗi run
    jobKeyMode: "preserve_run_at",      // claim mới không lùi lịch đã hẹn
    queueName: `run:${runId}`,          // không chạy song song với finalize/recompute khác
    runAt: secondsFromNow(cfg.pipeline.recomputeDebounceS), // mặc định 30
  });
}
```
`addJob` gọi `graphile_worker.add_job()` trong cùng transaction với việc ghi claim. Nếu job cùng `jobKey` đang chạy, graphile-worker tạo job mới cho lần tính lại kế tiếp, nên claim mới không bị bỏ sót.

### Micro-batch extract
`fetch` ghi evidence vào bảng chờ `extract_pending(run_id, evidence_id)`. Sau đó defer `extract_flush(run_id)` với `jobKey=extract:{run_id}` (`preserve_run_at`), `runAt=now+20s`.

Job flush **không giữ transaction trong lúc gọi LLM**. Dùng mô hình lease:
1. **Tx 1**: chiếm tối đa N dòng của run bằng `UPDATE extract_pending SET leased_until = now() + interval '10 min' WHERE (run_id, evidence_id) IN (SELECT … WHERE run_id = $1 AND (leased_until IS NULL OR leased_until < now()) ORDER BY enqueued_at LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING evidence_id`, rồi commit.
2. Gọi LLM song song theo giới hạn provider (ngoài transaction).
3. **Tx 2**: insert claim + xóa dòng `extract_pending` tương ứng. Worker chết giữa chừng thì lease hết hạn, dòng tự được chiếm lại.
4. Còn tồn thì tự defer lại.

> **Ghi chú triển khai (Bước 6, 2026-10-11).**
> - Chưa cấu hình LLM (llm.yaml còn chỗ giữ chỗ, thiếu `pricing`, hoặc thiếu secret) thì `extract_flush` đóng dòng `extract_pending` và run chạy tiếp chỉ với claim `rules`. Run vẫn tới `finalize`; Excel ghi `llm_models = (không dùng LLM)`.
> - Câu trích được kiểm trên **toàn văn trang**, không chỉ phần đã cắt cho vừa `max_input_tokens`. Claim LLM trùng (evidence, field, giá trị) với claim `rules` đã có thì không ghi lần hai.
> - LLM bị giới hạn tốc độ (`deferred`): trả lease và hẹn lại `extract_flush` theo `retryAfter`. Hết budget: ghi `budget.exceeded`, các trang còn lại đi tiếp chỉ với claim `rules`.
> - Chế độ `batch` (W3') chưa làm, mọi run đang chạy `realtime`.
> - Trang trích LLM lỗi được đếm (`extract_pending.attempts`, migration 0003). Sau 3 lần lỗi thì bỏ trang đó (vẫn giữ claim `rules`) và ghi `source.degraded` (key `llm:extract`). Lỗi đọc text ngoài "không tìm thấy" (MinIO sập…) được tính là lỗi, không bị coi như trang rỗng.
> - `extract_flush` hết lượt thử thì bỏ toàn bộ hàng chờ của run để run vẫn kết thúc. `recompute`/`finalize` (tối đa 5 lượt) hết lượt thì đặt run `failed` kèm lý do, không để treo ở `running`/`partial`.
> - `finalize` khóa dòng run và kiểm lại điều kiện "rảnh" trong cùng transaction với snapshot cuối và `completeRun`. Việc mới phát sinh trong lúc tính snapshot thì hoãn sang lần recompute sau. Export tự động dùng chế độ link của export config đã ghim (`signed` cần `EVIDENCE_LINK_SECRET`, thiếu thì quay về `ui`).
> - Query 1688 được đóng băng trong `query_log` nhưng đặt `skipped` cho tới Bước 8, nên điều kiện "pipeline rảnh" vẫn đạt.
> - `finalize` chạy khi pipeline rảnh: không còn query đang chạy hoặc chờ người, không còn hit chờ tải, `extract_pending` rỗng, không có human task mở. Nó ghi snapshot cuối, đặt `completed`, hoặc `completed_with_pending` khi có query bị chặn hoặc bị bỏ do hết budget, rồi xếp export xlsx (link `ui`) và gửi thông báo.

## 4.4 Rate limit, delay, backoff

### Token bucket trong PostgreSQL
Bảng `rate_bucket(key, capacity, refill_per_sec, tokens, refilled_at)`. Hàm nguyên tử `rate_take(p_key, p_cost, p_capacity, p_refill)` (định nghĩa đầy đủ trong [schema.sql](schema.sql)):
- tạo bucket nếu chưa có, theo `p_capacity`/`p_refill` lấy từ cấu hình;
- khóa dòng, nạp token theo thời gian trôi qua;
- trả `0` nếu lấy được, ngược lại trả **số giây cần chờ**.

Đã chạy thử trên PostgreSQL 16: với `1/6s`, lần gọi đầu trả 0, lần ngay sau trả 6,0.

Key: `src:<source>`, `dom:<registrable_domain>`, `llm:<provider>:rpm`, `llm:<provider>:tpm` (cost = số token ước tính), `serp:<provider>`.

Bucket được tạo/cập nhật từ `sources.yaml`/`llm.yaml` khi config version mới được kích hoạt.

### Không sleep, tự hẹn lại
```ts
async function guarded(job: JobRef, buckets: readonly Bucket[], queryLogId?: number): Promise<boolean> {
  for (const bucket of buckets) {
    const wait = await limiter.take(bucket.key, bucket.cost, bucket.capacity, bucket.refillPerSec);
    if (wait > 0) {
      await reschedule(job, wait + jitter(cfg.jitter));
      if (queryLogId) await queryLog.mark(queryLogId, "scheduled", { reasonCode: "RATE_LIMITED" });
      return false;
    }
  }
  return true;
}

async function reschedule(job: JobRef, delayS: number): Promise<void> {
  // Thêm job mới cùng payload và queue, hẹn trễ hơn; job hiện tại return bình thường.
  await workerUtils.addJob(job.task, job.payload, { queueName: job.queueName, runAt: secondsFromNow(delayS) });
}
```
Job hiện tại kết thúc thành công nên worker rảnh ngay. Job hẹn lại không mang `jobKey` của job đang chạy, để không ghi đè lên chính nó.

Nhịp như người (1688, website): sau mỗi request, job kế tiếp của cùng domain được hẹn `delay ∈ [min, max]` ngẫu nhiên. `queueName=dom:{domain}` bảo đảm concurrency 1 trên domain.

### Retry & backoff

| Lỗi | Hành động |
|---|---|
| Timeout, 5xx, 429, lỗi mạng | Retry exponential: `base × 2^attempt ± 20%` jitter, tối đa `max_attempts` (mặc định 4); 429 tôn trọng `Retry-After` |
| 403, 401, trang CAPTCHA/login (website) | `blocked`, **không retry tự động**; ghi lý do + lưu evidence trang chặn |
| CAPTCHA/login (1688) | `waiting_human` (§4.6) |
| 404, 410, DNS NXDOMAIN | `error` cuối, không retry |
| Lỗi provider LLM | Retry → fallback model (ch.06) |

### Circuit breaker
Bảng `source_health(key, state, consecutive_failures, opened_at, open_until)`, key là `src:<source>` hoặc `dom:<domain>`.

| Từ | Đến | Điều kiện |
|---|---|---|
| closed | open | ≥ `failure_threshold` lỗi liên tiếp (mặc định 5; 1688: 2 CAPTCHA) |
| open | half_open | `now ≥ open_until` (cooldown mặc định 10 phút, 1688: 30 phút). Chỉ **một** request được giành quyền thăm dò (khóa dòng); người khác chờ kết quả, hoặc tới khi quyền thăm dò hết hạn (`probe_timeout`, mặc định 2 phút) nếu worker thăm dò chết |
| half_open | closed | 1 request thành công |
| half_open | open | 1 request lỗi, cooldown × 2 (tối đa `max_cooldown_s`, mặc định 2 giờ) |

Khi `open`, job của key đó tự hẹn lại tới `open_until` với lý do `CIRCUIT_OPEN`. Chuyển trạng thái thì phát sự kiện `source.degraded`/`source.recovered`.

### Ngân sách
Trước mỗi lời gọi trả phí (SERP, LLM), job **đặt chỗ** chi phí ước tính một cách nguyên tử, để nhiều worker song song không cùng vượt trần:
1. Trong 1 transaction: `pg_advisory_xact_lock(hashtext('budget:' || service_group))`. `service` có dạng `<group>:<chi tiết>` (`llm:deepseek`, `serp:dataforseo:baidu`); với LLM, số tiền đặt chỗ lấy theo model **đắt nhất** trong chuỗi fallback để fallback không vượt trần.
2. Tính `committed + reserved` của run và của tháng từ `api_usage`.
3. Nếu `+ est_cost` còn trong trần thì insert `api_usage(status='reserved', cost_usd=est_cost)`, commit.
4. Gọi dịch vụ xong thì cập nhật dòng đó thành `committed` với chi phí thật. Lỗi thì `released`.
5. `prune` dọn dòng `reserved` treo quá 1 giờ thành `released`.

Vượt ngưỡng thì:
- query `skipped(BUDGET_EXCEEDED)`;
- sự kiện `budget.exceeded`;
- thông báo.

Ngưỡng 80% chỉ cảnh báo.

## 4.5 Idempotency

| Thực thể | Khóa duy nhất | Hành vi khi trùng |
|---|---|---|
| query_log | `(run_id, source, text_sha256)` | Bỏ qua |
| raw_hit | `(run_id, source, url_sha256)` | Cập nhật `best_rank`, thêm dòng `raw_hit_query` |
| evidence_blob | `sha256` nội dung | Dùng lại, không upload lại; mỗi lần lấy vẫn tạo 1 dòng `evidence` (URL + thời điểm) |
| llm_call | `cache_key` | Trả kết quả cache |
| claim | `(evidence_id, field, norm_sha256)` | Bỏ qua |
| job | `jobKey` | Gộp vào job đang chờ (giữ `runAt` cũ) |

Hủy run: đặt `run.status=cancelled`. Mọi job kiểm cờ này ở đầu và kết thúc sớm với `skipped(CANCELLED)`. Không kill job giữa chừng.

## 4.6 Người thao tác (1688)

### State machine `human_task`
```
open ─claim─▶ claimed ─resolve─▶ done
  │             │  └─release / vnc_token hết hạn + 15' ân hạn─▶ open
  └──────┬──────┘
         └─ expires_at ─▶ expired          cancel (run hủy) ─▶ cancelled
```

### Trình tự
1. `discover`/`fetch` của 1688 phát hiện login/CAPTCHA. Dấu hiệu nằm trong `sources.yaml`: URL chứa `login.1688.com`, `/punish`, selector slider `#nc_1_n1z`… Đây là cấu hình, có thể cập nhật khi trang đổi.
2. Job ghi `query_log.checkpoint = {page, offset, pending_urls[], profile_id}`, tạo `human_task(kind=login_1688|captcha, browser_profile_id, query_log_ids[], expires_at=now+cfg.timeout)` (mỗi profile chỉ một task mở, nhờ unique partial index), chuyển profile sang `needs_login`, **nhả lease profile**, ghi `query_log=waiting_human`, phát `human_task.opened`, gửi thông báo, **kết thúc**.
3. Job 1688 khác xin lease profile khác đang `ready` (xem SAD 03 §3.2 và ADR 0011). Chỉ khi **mọi** profile của site đều cần đăng nhập thì query mới gắn `waiting_human` và hẹn kiểm lại sau 5 phút. Tổng nhịp gọi 1688 luôn bị chặn bởi bucket `src:alibaba1688`, không tăng theo số profile.
4. UI: người dùng `claim`, nhận `vnc_token` (dùng 1 lần, TTL 15 phút), mở noVNC, thao tác, bấm **Đã xong** để `resolve`.
5. `resolve` gọi kiểm phiên qua CDP (mở trang tài khoản nhẹ):
   - phiên ổn: `done`, defer lại các job từ checkpoint, phát `human_task.resolved`;
   - chưa ổn: trả 409 kèm hướng dẫn, task giữ `claimed`.
6. Periodic `expire_human_tasks` (5 phút):
   - task `claimed` có `vnc_token_exp < now() - 15'` mà chưa resolve thì trả về `open` (xóa `claimed_by`, token), phát `human_task.opened` lại. Tránh kẹt vĩnh viễn khi người dùng rớt mạng;
   - task quá `expires_at` thì `expired`, query liên quan `waiting_human` thành lý do `HUMAN_TIMEOUT`, gọi `request_recompute` (finalize sẽ ra `completed_with_pending`).
7. Periodic `check_1688_session` (30–60 phút, trong `active_hours`): phiên hết thì tạo task trước, không chờ run.

Tra cứu doanh nghiệp (`registry_lookup`) dùng cùng bảng `human_task`. Khi snapshot có Shortlist, hệ thống tạo 1 task/supplier chưa có `registry_entry`. Task không chặn run.

## 4.7 Periodic tasks (scheduler)

| Task | Chu kỳ | Việc |
|---|---|---|
| `retry_stalled_jobs` | 5 phút | Worker mất heartbeat > 2 phút thì `forceUnlockWorkers` để job của nó chạy lại (graphile-worker chỉ tự mở khóa sau 4 giờ) |
| `expire_human_tasks` | 5 phút | §4.6 |
| `check_1688_session` | 30–60 phút | §4.6 |
| `run_schedules` | 1 phút | Tạo run cho `schedule` đến hạn |
| `upload_sweeper` | 10 phút | Evidence `pending_upload` quá 10 phút thì defer lại `upload` |
| `serp_poll_sweeper` | 5 phút | Task DataForSEO chưa có kết quả |
| `llm_batch_poll` | 5 phút | Batch LLM đang chờ |
| `prune` | hằng ngày | Xóa spool đã upload, `run_event` > 30 ngày, job graphile-worker thất bại vĩnh viễn > 14 ngày (job thành công bị xóa ngay khi xong), `refresh_token` hết hạn/thu hồi > 7 ngày; `api_usage` `reserved` treo > 1 giờ thành `released` |
| `restart_chrome_1688` | hằng tuần, ngoài `active_hours` | Khởi động lại container chrome-1688 (giữ profile) để tránh rò bộ nhớ; kiểm phiên sau khi lên |
| `disk_check` | 15 phút | Đĩa > 80% thì cảnh báo |
| `heartbeat` | 5 phút | Ping healthchecks.io |
| `daily_report` | 08:00 ICT | Tóm tắt run, chi phí, lỗi nguồn → Telegram |
