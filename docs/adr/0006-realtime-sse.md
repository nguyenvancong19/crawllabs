# 0006 — Realtime bằng SSE + LISTEN/NOTIFY

**Trạng thái:** Đề xuất · **Ngày:** 2026-10-01

## Bối cảnh
Web UI cần cập nhật tiến độ, snapshot mới, task chờ người theo thời gian thực. Luồng dữ liệu chủ yếu một chiều server → client.

## Quyết định
- SSE từ API.
- Job ghi `run_event` + `NOTIFY` trong cùng transaction. API `LISTEN` và đẩy cho client.
- `Last-Event-ID` để nhận bù từ bảng `run_event`.

## Phương án đã cân nhắc
- WebSocket: hai chiều không cần thiết; khó hơn qua proxy/auth. Chỉ dùng cho noVNC.
- Polling: đơn giản nhưng trễ và tốn request.
- Redis pub/sub: thêm thành phần.

## Hệ quả
- (+) Không thêm hạ tầng. Không mất sự kiện khi client rớt mạng.
- (−) `EventSource` gốc không gửi header auth, nên cần ticket ngắn hạn hoặc thư viện fetch-event-source.
- (−) Mỗi API instance giữ một kết nối LISTEN.
