# 0003 — LLM Gateway đa nhà cung cấp trên LiteLLM SDK

**Trạng thái:** Thay thế bởi [0013](0013-nodejs-typescript-backend.md) · **Ngày:** 2026-10-01

> Thiết kế `LLMGateway` dưới đây giữ nguyên. Chỉ thư viện bên dưới đổi từ LiteLLM SDK sang Vercel AI SDK (ADR 0013); giá model khai báo trong `llm.yaml`.

## Bối cảnh
Cần chọn model tốt nhất theo từng tác vụ và đổi nhà cung cấp (OpenAI, Anthropic, Gemini, DeepSeek, Qwen…) bằng cấu hình. Đồng thời phải giữ tính tái lập (cache), có fallback, ngân sách, batch API.

## Quyết định
- Lớp `LLMGateway` của ta chịu trách nhiệm: định tuyến theo tác vụ, cache theo `(task, prompt_ver, model, schema_ver, input_sha)`, budget, limiter, validate + repair, kiểm câu trích, ghi `llm_call`.
- Bên dưới gọi **LiteLLM SDK** (thư viện, không chạy LiteLLM Proxy) để có API thống nhất + bảng giá.
- Pin version kèm hash.
- Model mặc định chọn bằng eval golden set, không chọn theo cảm tính.

## Phương án đã cân nhắc
| Phương án | Nhược |
|---|---|
| Gọi SDK từng hãng trực tiếp | Lặp code, mỗi hãng một kiểu structured output |
| Chỉ dùng giao thức OpenAI-compatible | Đa số hãng hỗ trợ, nhưng tính năng (tool use, batch) không đồng đều |
| LiteLLM Proxy server | Thêm service, thêm điểm hỏng; không cần cho một ứng dụng |
| OpenRouter làm cổng duy nhất | Phụ thuộc một bên trung gian; không dùng batch API gốc |

## Hệ quả
- (+) Đổi model/provider = tạo config version mới.
- (+) Gateway tách biệt, nên thay LiteLLM bằng adapter tự viết mà không đụng nghiệp vụ.
- (−) Phụ thuộc thư viện bên thứ ba thay đổi nhanh. Pin + hash + test gateway giảm rủi ro.
