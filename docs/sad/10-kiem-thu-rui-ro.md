# 10 — Kiểm thử & Rủi ro

## 10.1 Chiến lược kiểm thử

| Tầng | Phạm vi | Công cụ | Mục tiêu |
|---|---|---|---|
| Unit | `core/`: chuẩn hóa SĐT/USCC/địa chỉ/tên, source group, union-find (gồm chống gộp nhầm), is_new, luật phân loại, cross-check 4 trạng thái, từng luật cờ, scoring breakdown, cột export | vitest, fast-check (thuộc tính: dedup không phụ thuộc thứ tự đầu vào) | Coverage `core/` ≥ 90%, toàn repo ≥ 80% |
| Contract (nguồn) | Parser từng plugin trên fixture thật: SERP JSON DataForSEO, website GBK/UTF-8, trang thư mục, shop/offer 1688, trang CAPTCHA/login 1688 | vitest + MSW / undici MockAgent + fixture HTML trong `test/fixtures/` của package nguồn | Khi nguồn đổi giao diện: thêm fixture mới, sửa selector (HĐ 7.2) |
| Integration | PG thật + graphile-worker: retry/backoff, `rate_take` + reschedule, circuit breaker, `jobKey` debounce, lease `extract_pending` (kill worker giữa lúc gọi LLM), đặt chỗ ngân sách với nhiều worker song song (không vượt trần), outbox upload (MinIO container), checkpoint 1688 → resolve → resume, nhả task `claimed` khi token hết hạn, trigger `has_open_human_task`, hủy run, SSE replay | vitest + testcontainers (postgres, minio) | Mọi luồng ch.04 |
| LLM gateway | Fallback, repair, cache, budget, batch (provider giả lập) | vitest, `MockLanguageModel` của AI SDK | |
| Kiểm câu trích | Quote hợp lệ/sai/phồn-giản/khoảng trắng/full-width | vitest | |
| E2E | Run case nghiệm thu (Estée Lauder + Lancôme, Quảng Châu) với SERP/LLM/website giả lập từ fixture → Excel; kiểm tự động PL03 #1, 2, 4, 5, 6, 8, 11, 13, 14 | vitest + exceljs đọc file | Chạy trong CI |
| Tái lập | Chạy `recompute` 2 lần trên cùng claim + config → hash snapshot bằng nhau | vitest | NFR-01 |
| Eval LLM | Golden set (ch.06 §6.6) | `make eval-llm` | Chạy tay/định kỳ, không chặn CI |
| Bảo mật | SSRF guard (IPv4/IPv6, IPv4-mapped, redirect, DNS rebinding), formula escape, RBAC ma trận, upload, token link `signed` hết hạn/sai chữ ký | vitest; `pnpm audit`, `trivy`, eslint-plugin-security | CI |
| Vận hành | Kill worker giữa job → job được retry; restart PG → hệ thống tự hồi; restore drill | Thủ công theo checklist | Trước bàn giao |

CI (GitHub Actions): `eslint` → `tsc --noEmit` → dependency-cruiser → unit → contract (`openapi:check`) → integration → E2E → build image → `trivy`.

## 10.2 Kiểm thử nghiệm thu

Thực hiện trên VPS production với dữ liệu thật, theo PL03:
1. Chuẩn bị: danh sách đối chiếu của Bên A, tài khoản 1688 đã đăng nhập, khóa DataForSEO/LLM, budget.
2. Chạy case nghiệm thu, theo dõi qua UI, xử lý human task.
3. Ép kịch bản #10: đăng xuất 1688 giữa run → kiểm task, thông báo, tiếp tục sau khi đăng nhập.
4. Đổi cấu hình (#8, #14): đổi trọng số + tắt một cột → recompute → so file.
5. Nhập 1 lead MXH + 1 tra cứu DN (#11) → có trong Excel.
6. Đối chiếu từng mục checklist, lưu file Excel + log làm biên bản.

## 10.3 Rủi ro

| # | Rủi ro | Khả năng | Ảnh hưởng | Giảm thiểu | Chủ |
|---|---|---|---|---|---|
| R1 | 1688 CAPTCHA/hết phiên dày, nhất là từ IP nước ngoài | Cao | Cao | Nhịp chậm, `active_hours`, giới hạn trang/giờ, kiểm phiên chủ động, egress HK; luôn chờ người | Backend |
| R2 | Website DN chặn IP ngoài TQ hoặc chậm | TB | TB | Egress HK; log `blocked` đủ lý do; proxy khi Bên A duyệt | Backend |
| R3 | DataForSEO thiếu chất lượng/độ phủ Baidu | Thấp–TB | Cao | Spike tuần 1; `SerpProvider` thay được (SerpAPI…) | Backend |
| R4 | LLM trích sai/bịa | TB | TB | Câu trích bắt buộc + kiểm; DOM cho 1688; eval golden set | Backend |
| R5 | Kết quả không tái lập khi đổi model | TB | TB | Cache theo model; run ghim config; snapshot ghi model | Backend |
| R6 | Chi phí vượt dự kiến | TB | TB | Budget cứng, batch mode, cache, cắt text, cảnh báo 80% | Vận hành |
| R7 | Gộp nhầm/không gộp supplier | TB | TB | Cạnh mạnh/yếu, chặn gộp khi USCC khác nhau, blocklist SĐT dùng chung; test thuộc tính fast-check | Backend |
| R8 | Selector 1688 hỏng khi trang đổi | Cao (dài hạn) | TB | Selector trong cấu hình; LLM fallback; contract test; bảo hành HĐ 7.2 | Backend |
| R9 | SSRF/XSS/injection từ nội dung crawl | Thấp | Cao | ch.09 §9.5 | Backend |
| R10 | Mất dữ liệu (PG/MinIO) | Thấp | Cao | Backup hằng đêm, restore drill, R2 mặc định | Vận hành |
| R11 | Phụ thuộc Vercel AI SDK (thay đổi API, sự cố supply-chain) | Thấp | TB | Sau `LLMGateway`; pin version + integrity hash; có thể thay bằng adapter OpenAI-compatible | Backend |
| R12 | Lệch phạm vi HĐ (web UI, n8n) | Thấp | Thấp | Web UI ghi là phần bổ sung; n8n giữ cho thông báo | PM |
| R13 | Dữ liệu qua nhà cung cấp LLM TQ | TB | TB (tùy Bên A) | Bên A chọn provider; tài liệu ghi rõ | PM |
| R14 | Tiến độ 4 tuần căng với phạm vi kiến trúc mở rộng | TB | Cao | Ưu tiên theo mốc HĐ; observability đầy đủ và egress HK có thể lùi sau nghiệm thu | PM |

## 10.4 Các mục chờ spike tuần 1 **[SPIKE]**

| Mục | Quyết định cần ra |
|---|---|
| Egress | SG đủ hay cần node HK cho `fetch`/`chrome-1688` |
| SERP | Standard vs Live; độ sâu; chất lượng Bing CN |
| LLM | Model mặc định + fallback cho `extract`, `classify` |
| Blob | R2 hay MinIO cho production |
| Tài nguyên | Kích thước VPS thực tế từ `docker stats` |
| Tham số | `render_threshold`, `max_pages_per_domain`, rate 1688, cooldown |
