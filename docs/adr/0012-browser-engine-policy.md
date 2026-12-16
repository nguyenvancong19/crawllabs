# 0012 — Chính sách engine trình duyệt (antidetect)

**Trạng thái:** **Từ chối** cho hợp đồng hiện tại · **Ngày:** 2026-10-05

## Bối cảnh
Có đề xuất cấu hình "antidetect" (giả vân tay thiết bị, script stealth, bỏ cờ tự động hóa, Chromium vá như CloakBrowser) để crawl. HĐ 9.4 và mục 1.4 quy định không vượt CAPTCHA, OTP, cơ chế chống bot bằng biện pháp kỹ thuật (SAD ràng buộc C1). HĐ 8.5 giao trách nhiệm tuân thủ điều khoản nền tảng cho Bên A.

## Quyết định
- Hệ thống chỉ có engine `chromium`: Chromium chuẩn, sandbox bật, không chỉnh sửa vân tay, không tiêm script giả thuộc tính trình duyệt.
- `browser_host` có registry engine. Cấu hình `engines.allowed` chỉ chấp nhận engine đã đăng ký **và** được ADR cho phép. API và UI tạo profile không có trường vân tay. Test tự động khẳng định điều này.
- Khi bị chặn, các biện pháp hợp lệ là:
  - giảm nhịp, `active_hours`;
  - egress gần (HK) hoặc proxy đã được Bên A duyệt;
  - **chờ người thao tác**.

## Điều kiện xem xét lại
Cần đủ cả ba:
1. Phụ lục hợp đồng sửa HĐ 9.4, có chữ ký hai bên.
2. Bên A xác nhận đánh giá điều khoản sử dụng của nền tảng đích.
3. ADR mới thay thế ADR này.

## Hệ quả
- (+) Tuân thủ hợp đồng; giảm rủi ro khóa tài khoản và rủi ro pháp lý.
- (−) Tỷ lệ gặp CAPTCHA có thể cao hơn, bù bằng human-in-the-loop và nhiều profile.
