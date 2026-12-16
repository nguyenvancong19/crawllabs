# Architecture Decision Records

Định dạng: Bối cảnh → Quyết định → Phương án đã cân nhắc → Hệ quả. Trạng thái: `Đề xuất` | `Chấp nhận` | `Thay thế bởi NNNN`.

| # | Quyết định | Trạng thái |
|---|---|---|
| [0001](0001-queue-procrastinate.md) | Hàng đợi job: Procrastinate trên PostgreSQL | Thay thế bởi 0013 |
| [0002](0002-claim-centric-model.md) | Mô hình dữ liệu lấy claim làm trung tâm, kết quả theo snapshot | Đề xuất |
| [0003](0003-llm-gateway.md) | LLM Gateway đa nhà cung cấp trên LiteLLM SDK | Thay thế bởi 0013 (gateway giữ nguyên) |
| [0004](0004-blob-storage.md) | Bằng chứng trên object storage S3-compatible (R2 mặc định) | Đề xuất |
| [0005](0005-human-task-checkpoint.md) | Job kết thúc khi cần người, chạy tiếp từ checkpoint | Đề xuất |
| [0006](0006-realtime-sse.md) | Realtime bằng SSE + LISTEN/NOTIFY | Đề xuất |
| [0007](0007-egress-nodes.md) | Egress node theo queue thay vì proxy mặc định | Đề xuất (chờ spike) |
| [0008](0008-config-versioning.md) | Cấu hình có version trong DB, YAML là định dạng trao đổi | Đề xuất |
| [0009](0009-1688-robots.md) | robots.txt trong luồng 1688 | Đề xuất (chờ spike) |
| [0010](0010-web-ui-stack.md) | Stack web UI và mức tận dụng crawl-lab | Đề xuất |
| [0011](0011-browser-host-profiles.md) | Browser host agent và profile trình duyệt | Đề xuất |
| [0012](0012-browser-engine-policy.md) | Chính sách engine trình duyệt (antidetect) | Từ chối cho HĐ hiện tại |
| [0013](0013-nodejs-typescript-backend.md) | Backend chuyển sang Node.js + TypeScript (graphile-worker, AI SDK) | Chấp nhận |
| [0014](0014-lead-scoring-and-search-reuse.md) | Chấm điểm đầu mối (nhóm A–D, liên hệ) và dùng lại kết quả tìm kiếm | Chấp nhận |
