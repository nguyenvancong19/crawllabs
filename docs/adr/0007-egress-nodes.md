# 0007 — Egress node theo queue thay vì proxy mặc định

**Trạng thái:** Đề xuất (chờ spike tuần 1) · **Ngày:** 2026-10-01

## Bối cảnh
Một số website TQ và 1688 có thể chặn hoặc hạn chế IP ngoài TQ. HĐ 6.4 chỉ cho dùng proxy TQ sau khi test và được Bên A duyệt.

## Quyết định
- Mỗi điểm ra Internet là một **egress** (`sg`, `hk`, `proxy:<name>`).
- Job `fetch` được defer vào queue `fetch.<egress>` theo `sources.<name>.egress`.
- Node HK chỉ chạy worker lắng nghe queue của mình, nối về PG qua WireGuard/Tailscale, upload thẳng lên R2.
- Proxy là một egress cấu hình được, mặc định tắt.

## Phương án đã cân nhắc
- Proxy TQ cho mọi request: chi phí, cần duyệt, chất lượng không ổn định.
- Chuyển toàn bộ hệ thống sang HK: noVNC trễ hơn từ VN, chi phí cao hơn cho phần không cần.

## Hệ quả
- (+) Chỉ phần cần đi từ HK mới chạy ở HK. Thêm/bớt node không đổi code.
- (−) Thêm một máy và kết nối mạng riêng cần giám sát.
