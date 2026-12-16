# 0002 — Mô hình dữ liệu lấy claim làm trung tâm, kết quả theo snapshot

**Trạng thái:** Đề xuất · **Ngày:** 2026-10-01

## Bối cảnh
HĐ yêu cầu:
- mọi thông tin có URL + câu trích;
- cross-check theo số nguồn độc lập;
- đổi luật/trọng số rồi chạy lại không sửa code;
- thêm nguồn Phase 2 không đổi lõi.

Kết quả cũng phải xuất hiện dần trong khi run đang chạy.

## Quyết định
- Mỗi dữ kiện là một `claim` bất biến (field, giá trị gốc/chuẩn hóa, câu trích, evidence, source group, thời điểm).
- `supplier` và mọi kết quả (verification, risk_flag, score) là **hàm thuần** của tập claim + config, lưu theo `run_snapshot` tăng dần.
- `supplier_key` ổn định để theo dõi supplier xuyên các run.

## Phương án đã cân nhắc
- Bảng `supplier` rộng, cập nhật tại chỗ: đơn giản nhưng mất truy vết, khó recompute, khó cross-check.
- Event sourcing đầy đủ: quá mức cần thiết.

## Hệ quả
- (+) Cross-check = đếm source group. Mỗi ô Excel truy ngược được. Recompute vài giây, không crawl lại.
- (+) Snapshot cho phép so sánh trước/sau hiệu chỉnh và hiển thị kết quả tạm thời.
- (−) Nhiều dòng hơn; cần index tốt và dọn snapshot trung gian.
