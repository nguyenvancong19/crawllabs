# Kiểm chứng bản dự án độc lập

## Đã thực hiện trên SourcingHub SaaS

- Cài dependency theo lockfile trong thư mục riêng.
- TypeScript toàn bộ workspace đạt.
- Build giao diện production đạt. Vite có cảnh báo kích thước một số chunk.
- 28 tệp kiểm thử core, tổng cộng 414 kiểm thử đạt.
- 48 tệp kiểm thử giao diện, tổng cộng 230 kiểm thử đạt.
- Kiểm tra OpenAPI snapshot đạt.
- Kiểm tra cú pháp hai script setup/dev đạt.
- Chạy setup hai lần. Lần đầu sinh khóa mới, lần sau bảo toàn .env.
- Kiểm tra cấu hình riêng của PostgreSQL, MinIO, SMTP, bucket và tên Docker Compose.
- Kiểm tra gói ZIP có đủ dữ liệu địa giới trong packages/core/src/data.

Các kiểm thử giao diện dùng môi trường giả lập và API mock. Kết quả này xác nhận luồng giao diện và các quy tắc được kiểm thử trong phạm vi bộ test.

## Cần kiểm chứng khi chạy với dịch vụ thật

Môi trường tạo bản này chưa có Docker/PostgreSQL thật, SMTP Internet hoặc tài khoản nguồn dữ liệu để chạy crawl trực tiếp. Vì vậy, cần thực hiện trên máy triển khai

1. Khởi động hạ tầng và chạy tất cả migration.
2. Tạo admin, đăng ký tài khoản người dùng và kiểm tra email qua Mailpit.
3. Cấu hình SMTP thực tế nếu muốn gửi vào hộp thư Internet.
4. Kiểm tra hai tài khoản không đọc được dữ liệu lần chạy của nhau.
5. Nhập nhu cầu sản phẩm mới, cấu hình nguồn và chạy thử crawler.
6. Đối chiếu kết quả, bằng chứng, khả năng OEM/ODM và các lỗi nguồn.

## Nguồn dữ liệu và thuật toán kế thừa

Các quy tắc chấm điểm từ base tiếp tục là điểm khởi đầu cho dự án. Khi mở rộng ngành hàng, cần hiệu chỉnh tiêu chí và trọng số bằng dữ liệu đối chiếu.

Mã vai trò operator được dùng cho Người dùng để tương thích lớp dữ liệu kế thừa. Người dùng không có quyền quản lý hạ tầng.

## Điều chỉnh đóng gói

Bản ZIP trung gian trước đây đã loại nhầm thư mục dữ liệu mã nguồn địa giới Trung Quốc khi loại dữ liệu chạy tạm. Bản SourcingHub này khôi phục các tệp gốc và giấy phép, chỉ loại dữ liệu chạy tạm theo đường dẫn cụ thể. Mã nguồn được kiểm tra lại sau khi khôi phục.
