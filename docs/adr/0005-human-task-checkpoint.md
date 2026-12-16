# 0005 — Job kết thúc khi cần người, chạy tiếp từ checkpoint

**Trạng thái:** Đề xuất · **Ngày:** 2026-10-01

## Bối cảnh
1688 có thể yêu cầu đăng nhập/CAPTCHA bất kỳ lúc nào. Người xử lý có thể mất vài phút đến vài giờ. HĐ cấm bypass, chỉ dừng nguồn đó, các nguồn khác chạy tiếp (PL03 #10).

## Quyết định
Khi phát hiện cần người, job làm 4 việc rồi **kết thúc thành công**:
1. ghi `checkpoint`;
2. tạo `human_task`;
3. đặt query `waiting_human`;
4. thông báo.

`resolve` kiểm phiên rồi defer job mới từ checkpoint. Hết hạn thì `expired`, run kết thúc với `completed_with_pending`. Mỗi tài khoản 1688 có tối đa một task mở. Các job khác của tài khoản đó tự hoãn.

## Phương án đã cân nhắc
- Job giữ kết nối và chờ (poll DB): chiếm worker hàng giờ; dễ bị coi là stalled; mất tiến độ khi worker restart.
- Temporal signal/wait: hợp lý nhưng kéo theo ADR 0001 khác.

## Hệ quả
- (+) Worker không bị giữ; restart bất kỳ lúc nào cũng không mất tiến độ.
- (−) Mỗi plugin có thể chờ người phải định nghĩa checkpoint rõ ràng.
