# 06 — LLM Gateway

## 6.1 Vai trò

LLM chỉ dùng ở 3 tác vụ:
- `keyword_variants`;
- `extract` (kèm kiểm câu trích);
- `classify` (chỉ gợi ý, luật ghi đè).

Mọi lời gọi đi qua `LLMGateway`. Code nghiệp vụ không import SDK nhà cung cấp.

```ts
export interface LLMGateway {
  run<T extends z.ZodType>(task: LlmTask, payload: unknown, out: T, ctx: RunCtx): Promise<LLMResult<z.infer<T>>>;
  submitBatch(task: LlmTask, items: readonly BatchItem[], ctx: RunCtx): Promise<string>; // trả batch_id
  pollBatch(batchId: string): Promise<BatchStatus>;
}

export interface LLMResult<T> {
  readonly output: T | null;
  readonly status: "ok" | "invalid" | "error" | "budget" | "deferred"; // deferred: hết token rate → job tự hẹn lại sau retryAfterS
  readonly provider: string;
  readonly model: string;
  readonly cacheHit: boolean;
  readonly llmCallId: number;
}
```

## 6.2 Cấu hình (`llm.yaml`, có version)

```yaml
providers:
  openai:     {api_base: null, secret: openai, structured: strict}
  anthropic:  {api_base: null, secret: anthropic, structured: tool}
  gemini:     {api_base: null, secret: gemini, structured: strict}
  deepseek:   {api_base: "https://api.deepseek.com", secret: deepseek, structured: json_mode}
  qwen:       {api_base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", secret: qwen, structured: json_mode}
  openrouter: {api_base: "https://openrouter.ai/api/v1", secret: openrouter, structured: json_mode}

tasks:
  keyword_variants:
    model: deepseek/deepseek-chat
    temperature: 0.3
    max_output_tokens: 800
    fallbacks: [openai/<mini-tier>]
    prompt: keyword_variants@v1
  extract:
    model: <chọn sau eval>            # [SPIKE]
    temperature: 0
    max_input_tokens: 12000
    max_output_tokens: 2000
    mode: realtime                     # realtime | batch ; run có thể ghi đè
    structured: auto                   # strict | json_mode | auto (theo năng lực provider)
    fallbacks: [<model 2>, <model 3>]
    prompt: extract@v1
  classify:
    model: <chọn sau eval>
    temperature: 0
    prompt: classify@v1

limits:
  deepseek:  {rpm: 300, tpm: 1000000, concurrency: 16}
  openai:    {rpm: 500, tpm: 400000,  concurrency: 16}

pricing:                              # bắt buộc cho mọi model dùng ở trên; USD / 1M token
  "deepseek/deepseek-chat": {input_per_mtok: <giá vào>, output_per_mtok: <giá ra>}   # lấy từ trang giá của hãng

budget:
  per_run_usd: 3.0
  per_month_usd: 50.0
  warn_ratio: 0.8
```

- `secret` trỏ tới bảng `provider_secret` (khóa mã hóa AES-GCM, KEK ở env `SECRETS_KEK`). Admin cập nhật qua API, API không bao giờ trả lại plaintext.
- Tên model ghi dạng `provider/model`. Gateway ánh xạ `provider` sang provider của AI SDK: `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/deepseek`; Qwen và OpenRouter đi qua provider OpenAI-compatible với `api_base`. Đổi model là tạo config version mới, không cần deploy.
- Prompt lưu trong repo `packages/infra/src/llm/prompts/<task>@<version>.md`. Đổi prompt thì tăng version, nên cache tự vô hiệu.

## 6.3 Luồng một lời gọi

```
run(task, payload, out)
 ├─ cfg = run.config_versions.llm.tasks[task]
 ├─ input = prepare(payload)                        # cắt text, chọn khối liên quan, ≤ max_input_tokens
 ├─ key = sha256(task, cfg.prompt, model, schema_ver(out), sha256(input))
 ├─ cache hit (llm_call.status=ok)? → trả output, cache_hit=true
 ├─ budget.reserve(run, est_cost) ── vượt → status=budget   # đặt chỗ nguyên tử (ch.04 §4.4)
 ├─ for model in [cfg.model, *cfg.fallbacks]:
 │    ├─ limiter: llm:{provider}:rpm (1), llm:{provider}:tpm (est_tokens) → thiếu thì reschedule job (ch.04 §4.4)
 │    ├─ call (retry 3 lần với 429/5xx/timeout, exponential + jitter)
 │    ├─ parse + validate zod
 │    │    └─ lỗi → 1 lần repair (gửi lỗi validate + output cũ) → vẫn lỗi → thử model kế
 │    └─ ok → break
 ├─ ghi llm_call(key, task, provider, model, prompt_ver, tokens, cost, latency, status, response)
 ├─ api_usage: reserved → committed (chi phí thật) | released (lỗi)
 └─ trả LLMResult
```

Cache key gồm model, nên kết quả từ model fallback cũng được cache theo đúng model đó. Run ghi lại model thực dùng cho từng evidence, xem được trong sheet "Cấu hình lần chạy".

### Structured output theo năng lực provider

| Năng lực | Cách dùng |
|---|---|
| JSON schema strict (OpenAI, Gemini, một số model OpenRouter) | Gửi JSON Schema sinh từ zod |
| Tool/function calling (Anthropic) | Schema dưới dạng tool input |
| Chỉ JSON mode (DeepSeek, Qwen) | System prompt chứa schema + ví dụ; validate + repair |

Năng lực khai báo theo provider trong `llm.yaml` (`providers.<name>.structured`). Task đặt `structured: auto` thì dùng giá trị của provider; đặt cụ thể thì ghi đè.

### Chuẩn bị input cho `extract`
1. Text chính từ Readability. Thêm bảng/khối footer nếu có SĐT/địa chỉ (Readability hay bỏ footer, trong khi footer website TQ thường chứa liên hệ).
2. Nếu vượt `max_input_tokens`: chia đoạn, ưu tiên đoạn chứa regex SĐT, `地址`, `公司`, `统一社会信用代码`, tên brand. Bỏ đoạn điều hướng lặp.
3. Ghi `input_sha` vào `llm_call` để tái lập.

## 6.4 Chế độ batch

- Run hoặc tác vụ đặt `mode: batch`. `extract_flush` gom item thành JSONL rồi gọi `submit_batch`. Ghi `llm_batch(provider, batch_id, status, item_count)`.
- `llm_batch_poll` (5 phút) gọi `poll_batch`. Xong thì mỗi item đi qua cùng đường validate → kiểm câu trích → claim như realtime, rồi `request_recompute`.
- Provider không hỗ trợ batch thì gateway tự rơi về realtime và ghi log.
- Triển khai dự kiến dùng batch API của AI SDK (`experimental_startBatch` / `getBatchStatus` / `getBatchResults`); chưa làm ở Bước 4, sẽ làm cùng worker W3.
- Run ở chế độ batch vẫn ra kết quả tạm thời, chỉ chậm hơn (theo SLA batch của provider).

## 6.5 Ngân sách & đo lường

- Giá mỗi lời gọi tính từ `pricing` trong `llm.yaml` (USD / 1M token vào và ra) nhân số token provider trả về. AI SDK không kèm bảng giá, nên model thiếu giá thì validate config báo lỗi, không kích hoạt được.
- `api_usage(run_id, service='llm:<provider>', units, cost_usd, status)` ghi theo vòng `reserved → committed|released`. Kiểm budget cộng `committed + reserved` dưới advisory lock, nên nhiều worker song song không cùng vượt trần (đáp ứng HĐ 6.3, PL03 #12).
- Metric: `llm_calls_total{provider,model,task,status}`, `llm_tokens_total`, `llm_cost_usd_total`, `llm_latency_seconds`, `llm_cache_hits_total`, `llm_quote_drop_ratio`.

## 6.6 Đánh giá & chọn model

| Hạng mục | Nội dung |
|---|---|
| Golden set | 60–100 trang thật: website DN (có GBK), trang thư mục, shop 1688, trang không liên quan. Mỗi trang gán nhãn tay các trường của §5.3. Lưu trong `eval/golden/` (HTML + `labels.json`) |
| Chỉ số | Precision/recall theo trường; tỷ lệ JSON hợp lệ; tỷ lệ câu trích bị loại; chi phí/trang; p50/p95 latency; độ ổn định (chạy 2 lần, so khác biệt) |
| Ứng viên | Các model rẻ/vừa của OpenAI, Anthropic, Google, DeepSeek, Qwen tại thời điểm eval |
| Lệnh | `make eval-llm TASK=extract MODELS="a,b,c"` xuất `eval/reports/<date>.md` |
| Quyết định | Chọn model mặc định + 2 fallback cho mỗi tác vụ, ghi ADR. Chạy lại khi có model mới hoặc prompt đổi version |

## 6.7 Dữ liệu và quyền riêng tư

Dữ liệu gửi cho LLM chỉ là nội dung trang công khai đã thu thập, không chứa danh sách đối chiếu hay thông tin nội bộ của Bên A. Việc dùng nhà cung cấp đặt tại Trung Quốc (DeepSeek, Qwen) do Bên A quyết định qua cấu hình. Tài liệu vận hành ghi rõ điều này.
