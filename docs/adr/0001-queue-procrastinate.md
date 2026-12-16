# 0001 — Hàng đợi job: Procrastinate trên PostgreSQL

**Trạng thái:** Thay thế bởi [0013](0013-nodejs-typescript-backend.md) · **Ngày:** 2026-10-01

> Backend chuyển sang Node.js. Hàng đợi dùng graphile-worker trên PostgreSQL; ADR 0013 có bảng ánh xạ tính năng. Lý do chọn hàng đợi trên PostgreSQL ở dưới vẫn còn hiệu lực.

## Bối cảnh
Cần hàng đợi hỗ trợ:
- hẹn lịch (delay tránh rate limit);
- gộp job trùng (debounce recompute);
- tuần tự hóa theo khóa (một domain, một run);
- retry có backoff;
- periodic task cho vận hành 24/7.

Ngoài ra trạng thái job phải truy vấn được cùng dữ liệu nghiệp vụ. Tải thấp (10–30 run/tháng, vài nghìn job/run). Hệ thống bàn giao cho khách, nên càng ít thành phần càng tốt.

## Quyết định
Dùng **Procrastinate** với PostgreSQL. Tính năng sử dụng: `schedule_in/at`, `queueing_lock`, `lock`, `RetryStrategy`, periodic tasks, queue riêng theo loại việc/egress.

## Phương án đã cân nhắc
| Phương án | Ưu | Nhược |
|---|---|---|
| Celery + Redis | Hệ sinh thái lớn, Flower | Thêm Redis; trạng thái job tách khỏi DB; không có `lock` theo khóa sẵn |
| Dramatiq/ARQ + Redis | Gọn | Vẫn thêm Redis; ít tính năng lock/debounce |
| Temporal | Durable workflow mạnh, rất hợp human-in-the-loop dài | Thêm server + DB riêng, khái niệm mới (workflow determinism); khó cho bên tiếp quản; quá mức cho quy mô |
| Prefect/Airflow | Lập lịch, UI | Nặng, thiên về data pipeline theo DAG cố định |

## Hệ quả
- (+) Một DB cho mọi trạng thái. Transaction ghi dữ liệu + defer job nguyên tử. Backup một chỗ.
- (+) Rate limiter và circuit breaker cũng nằm trong PG, nhất quán giữa nhiều worker và nhiều node.
- (−) Thông lượng queue thấp hơn Redis. Chấp nhận được ở quy mô này. Nếu tăng 100 lần thì xem lại.
- (−) Workflow dài (chờ người) phải tự mô hình hóa bằng state machine + checkpoint (ADR 0005).
