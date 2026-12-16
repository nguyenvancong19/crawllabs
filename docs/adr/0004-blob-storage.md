# 0004 — Bằng chứng trên object storage S3-compatible (R2 mặc định)

**Trạng thái:** Đề xuất · **Ngày:** 2026-10-01

## Bối cảnh
Bằng chứng (HTML, text, ảnh chụp) phải xem lại được kể cả khi trang gốc bị xóa (PL01 §1). Dung lượng tăng theo thời gian. Hệ thống cần scale nhiều worker/node mà không chia sẻ đĩa.

## Quyết định
- Interface `BlobStore` S3-compatible (AWS SDK v3: `@aws-sdk/client-s3`).
- Production mặc định **Cloudflare R2**. **MinIO** cho dev/CI, hoặc production nếu Bên A yêu cầu (khi đó bắt buộc mirror sang R2/B2).
- Key content-addressed theo sha256.
- Ghi spool cục bộ rồi upload qua outbox job.
- Bucket private, truy cập qua API → presigned URL.

## Phương án đã cân nhắc
- Volume đĩa cục bộ (drawio v1): đơn giản nhưng gắn chặt một máy, khó scale, phải backup lớn.
- Lưu blob trong PostgreSQL: phình DB, backup chậm.

## Hệ quả
- (+) Worker không trạng thái; egress node HK upload thẳng lên R2.
- (+) Không lưu trùng nhờ content-addressing; link Excel bền nhờ đi qua API.
- (−) Phụ thuộc mạng tới R2: outbox + sweeper xử lý.
- (−) MinIO tự host cần thêm vận hành.
