# Tài liệu Kiến trúc Hệ thống (SAD) — AI Supplier Sourcing

| | |
|---|---|
| Phiên bản | 0.1 (bản thảo để review) |
| Ngày | 2026-10-01 |
| Đơn vị lập | Công ty TNHH Snailsoft |
| Căn cứ | Hợp đồng MVP AI Supplier Sourcing + Phụ lục 01/02/03; `Kien-truc-AI-Supplier-Sourcing.drawio`; plan `.claude/plan/system-design-techstack-v2.md` |
| Trạng thái | Chờ kết quả spike tuần 1 để chốt các mục đánh dấu **[SPIKE]** |

## Đối tượng đọc

- Kỹ sư backend xây dựng hệ thống (đọc toàn bộ).
- Người làm web UI (chương 3, 4, 8).
- Người vận hành/tiếp quản kỹ thuật phía Bên A (chương 3, 9).

## Mục lục

| Chương | Nội dung |
|---|---|
| [01 — Tổng quan](01-tong-quan.md) | Mục tiêu, phạm vi, thuật ngữ, ràng buộc, giả định |
| [02 — Yêu cầu](02-yeu-cau.md) | Tác nhân, use case, ánh xạ checklist nghiệm thu, yêu cầu phi chức năng |
| [03 — Kiến trúc](03-kien-truc.md) | Tech stack, container, topology, luồng dữ liệu |
| [04 — Mô hình thực thi](04-thuc-thi.md) | Run → Wave → Job, state machine, rate limit, backoff, idempotency, người thao tác |
| [05 — Xử lý dữ liệu](05-xu-ly-du-lieu.md) | Từ khóa, fetch, trích xuất, chuẩn hóa, loại trùng, phân loại, cross-check, cờ rủi ro, scoring, export |
| [06 — LLM Gateway](06-llm-gateway.md) | Đa nhà cung cấp, định tuyến, cache, batch, ngân sách, eval |
| [07 — Lưu trữ](07-luu-tru.md) | Mô hình dữ liệu PostgreSQL, object storage (R2/MinIO), cấu hình có version |
| [08 — API](08-api.md) | REST, SSE, auth, hợp đồng cho web UI |
| [09 — Vận hành & Bảo mật](09-van-hanh-bao-mat.md) | 24/7, giám sát, backup/DR, deploy, bảo mật |
| [10 — Kiểm thử & Rủi ro](10-kiem-thu-rui-ro.md) | Chiến lược test, ánh xạ nghiệm thu, rủi ro |
| [schema.sql](schema.sql) | DDL tham chiếu |
| [config-examples/](config-examples/) | File cấu hình mẫu |
| [../adr/](../adr/) | Các quyết định kiến trúc (ADR) |
| [../diagrams/kien-truc-v2.drawio](../diagrams/kien-truc-v2.drawio) | Sơ đồ v2 |
