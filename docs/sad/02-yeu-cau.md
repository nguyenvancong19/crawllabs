# 02 — Yêu cầu

## 2.1 Tác nhân

| Tác nhân | Vai trò hệ thống | Việc chính |
|---|---|---|
| Quản trị (admin) | `admin` | Quản lý người dùng, khóa API nhà cung cấp, cấu hình, ngân sách |
| Người vận hành | `operator` | Tạo run, xử lý human task, nhập lead, nhập tra cứu DN, xuất file |
| Người xem | `viewer` | Xem kết quả, tải Excel |
| Bộ lập lịch | hệ thống | Chạy run định kỳ, kiểm phiên 1688, dọn job, backup |
| Hệ thống ngoài | — | DataForSEO, nhà cung cấp LLM, website DN, 1688, R2/MinIO, Telegram, n8n |

## 2.2 Use case

| UC | Tên | Tác nhân | Mô tả ngắn | Checklist PL03 |
|---|---|---|---|---|
| UC01 | Tạo run | operator | Nhập brand, city, supplier type, tiêu chí, chế độ (realtime/batch). Hệ thống ghim version cấu hình, sinh từ khóa, chạy | #1, #8 |
| UC02 | Theo dõi tiến độ | operator, viewer | Xem trạng thái run, truy vấn theo nguồn, sự kiện realtime | #13 |
| UC03 | Xem kết quả tạm thời | operator, viewer | Xem Longlist/Shortlist ngay khi có snapshot đầu tiên | — (HĐ 2.4 raw longlist) |
| UC04 | Xem chi tiết supplier | operator, viewer | Claim, câu trích, ảnh bằng chứng, trạng thái xác minh, cờ, giải thích điểm | #2, #5, #6 |
| UC05 | Xử lý human task 1688 | operator | Nhận thông báo, mở noVNC trong UI, đăng nhập/giải CAPTCHA, xác nhận xong | #10 |
| UC06 | Nhập lead mạng xã hội | operator | Dán link/ID RED, Douyin, WeChat kèm ghi chú | #11 |
| UC07 | Nhập kết quả tra cứu DN | operator | Với supplier trong Shortlist: nhập USCC, tên pháp nhân, tình trạng, ngày thành lập, ngành nghề | #11 |
| UC08 | Tải danh sách đối chiếu | operator | Upload CSV/XLSX tên công ty/shop/website/SĐT/WeChat của Bên A | #3 |
| UC09 | Sửa cấu hình | admin, operator | Tạo version mới cho từ khóa, trọng số, luật cờ, cột/trường xuất. Validate trước khi lưu | #8, #9, #14 |
| UC10 | Tính lại | operator | Áp cấu hình mới lên run cũ mà không crawl lại | #8, #9 |
| UC11 | Xuất file | operator (tạo), viewer (tải file đã có) | Xuất Excel/CSV theo cấu hình cột, tại bất kỳ snapshot nào | #1, #6, #7 |
| UC12 | Lập lịch | admin | Run định kỳ theo cron | — |
| UC13 | Cấu hình LLM & ngân sách | admin | Chọn provider/model theo tác vụ, nhập khóa API, đặt trần chi phí | #12 |
| UC14 | Hủy / lưu trữ run | operator (hủy), admin (lưu trữ) | Dừng run; job đang chạy kết thúc an toàn. Lưu trữ ẩn run khỏi danh sách, không xóa dữ liệu | — |
| UC15 | Quản lý profile trình duyệt | admin (tạo/sửa), operator (đăng nhập, kiểm phiên) | Profile = tài khoản site (1688) gắn browser host, giới hạn, proxy đã duyệt; mở phiên đăng nhập qua noVNC | #7, #10 |

## 2.3 Ánh xạ checklist nghiệm thu (PL03) → thành phần

| # | Tiêu chí | Thành phần đáp ứng | Kiểm tự động được |
|---|---|---|---|
| 1 | Chạy đầu → cuối không sửa code | Run orchestration (ch.04), export (ch.05) | Có (E2E) |
| 2 | Mỗi supplier Longlist có URL hoặc ảnh | Evidence + blob store (ch.07) | Có |
| 3 | Có supplier mới | Reference list + `is_new` (ch.05 §5.6) | Có (với dữ liệu thật) |
| 4 | Không còn bản ghi trùng | Dedup union-find (ch.05 §5.5) | Có |
| 5 | Có loại hình, điểm + giải thích, xác minh, cờ | Classify, crosscheck, risk, scoring (ch.05) | Có |
| 6 | Thông tin có URL + câu trích | Claim + kiểm câu trích (ch.05 §5.3) | Có |
| 7 | Có trường 1688 | Plugin 1688 (ch.05 §5.2) | Bán tự động |
| 8 | Đổi đầu vào/cấu hình chạy lại ra kết quả mới | Config version + recompute (ch.07 §7.3) | Có |
| 9 | 02 vòng hiệu chỉnh | Quy trình + config version | Thủ công |
| 10 | 1688 hết phiên → dừng, báo, chạy tiếp | Human task + checkpoint (ch.04 §4.6) | Integration test |
| 11 | Form lead và tra cứu DN vào đúng Excel | API nhập tay + export (ch.08) | Có |
| 12 | Tài khoản đứng tên Bên A; hạn mức chi phí | Budget + `api_usage` (ch.06 §6.5) | Thủ công + có |
| 13 | Log discovery đủ theo truy vấn/nguồn | `query_log` + sheet Log (ch.04, ch.05 §5.10) | Có |
| 14 | Bật/tắt trường output qua cấu hình | `export_columns` (ch.05 §5.10) | Có |

## 2.4 Yêu cầu phi chức năng

| Mã | Thuộc tính | Yêu cầu | Đo bằng |
|---|---|---|---|
| NFR-01 | Tái lập | Cùng claim + cùng config version → cùng snapshot (từng byte của phần điểm/cờ/xác minh) | Test so sánh hash snapshot |
| NFR-02 | Truy vết | 100% giá trị trong Excel có `claim_id` → evidence → URL + câu trích | Test E2E |
| NFR-03 | Sẵn sàng | API sẵn sàng ≥ 99% theo tháng; service tự khởi động lại; không mất job khi worker chết | Uptime monitor, test kill worker |
| NFR-04 | Kết quả sớm | Snapshot đầu tiên ≤ 15 phút sau khi run bắt đầu ở chế độ realtime (khi nguồn bình thường) | Metric `run_first_snapshot_seconds` |
| NFR-05 | Lịch sự với nguồn | Không vượt rate cấu hình theo nguồn/domain; không retry khi bị chặn | Metric + log |
| NFR-06 | Chi phí | Không vượt trần chi phí theo run/tháng; ghi `api_usage` mỗi run | Test budget |
| NFR-07 | Khôi phục | RPO ≤ 24h, RTO ≤ 2h; diễn tập restore trước bàn giao | Biên bản diễn tập |
| NFR-08 | Bảo mật | HTTPS; auth + RBAC; không lộ cổng nội bộ; chống SSRF/XSS/formula injection | Checklist ch.09 |
| NFR-09 | Mở rộng | Thêm nguồn = thêm 1 plugin; scale worker bằng số replica | Review code |
| NFR-10 | Di chuyển | Dựng lại trên VPS mới bằng `docker compose up` + restore | Diễn tập |
| NFR-11 | Quan sát | Mọi job có log JSON với `run_id`, `job_id`, `source`; metric theo queue/nguồn | Dashboard |
