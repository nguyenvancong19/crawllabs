# CrawlLabs SaaS – tài khoản và tìm nguồn theo sản phẩm

Bản này phát triển trực tiếp từ base React/Vite + Fastify + PostgreSQL đã gửi.

## Chức năng

- Đăng ký bằng email và mật khẩu tối thiểu 12 ký tự.
- Gửi liên kết xác minh qua SMTP. Token ngẫu nhiên 32 byte, chỉ lưu SHA-256 trong PostgreSQL, dùng một lần và hết hạn sau 24 giờ.
- Gửi lại xác minh, giới hạn yêu cầu theo IP và khoảng gửi lại 60 giây.
- Trang xác minh dùng nút xác nhận. Token ở fragment URL, được xóa khỏi thanh địa chỉ sau khi xác minh.
- Đăng nhập, refresh và API kiểm tra email đã xác minh.
- Admin quản lý người dùng và hạ tầng. Người dùng tạo tìm kiếm, xem tiến độ, bằng chứng, kết quả và xuất dữ liệu của mình.
- Đầu vào gồm loại sản phẩm, tên tìm kiếm tương đương, mô tả chi tiết, thành phố/khu vực, loại nhà cung cấp và nguồn.
- Tên sản phẩm tùy nhập. Nên bổ sung cách gọi tiếng Anh/Trung để tăng độ phủ. Phiên bản này chưa dịch tự động.
- Worker dùng bộ từ khóa riêng theo sản phẩm và bỏ gói truy vấn thương hiệu mỹ phẩm khỏi luồng này.
- Hỗ trợ lựa chọn nhà máy OEM/ODM. Trong chế độ sản phẩm, luồng Alibaba và xếp hạng không tự loại chào OEM/ODM.
- Mô tả lưu ở criteria.sourcing, được đưa vào ngữ cảnh trích xuất khi LLM hoạt động. Mô tả là nhu cầu người mua, các thuộc tính nhà cung cấp vẫn cần bằng chứng từ nguồn.

## Chạy local

Yêu cầu Node.js >=22, pnpm theo package.json, Docker Desktop.

1. Giải nén vào thư mục mới. Nếu cập nhật thư mục cũ, sao lưu dữ liệu và .env rồi chép đè mã nguồn.
2. Chạy pnpm install.
3. Sao chép .env.example thành .env. Nếu đã có .env, bổ sung SMTP và kiểm tra PUBLIC_BASE_URL. Đặt JWT_SECRET ngẫu nhiên, giữ cấu hình MinIO/LLM/nguồn đang dùng và khóa SECRETS_KEK theo base.
4. Chạy docker compose -f deploy/compose.dev.yml up -d.
5. Chạy pnpm --filter @sourcinghub/db migrate. Migration 0016 thêm cột xác minh và bảng token.
6. Nếu chưa có admin, chạy pnpm --filter @sourcinghub/worker admin user create --email admin@example.com --role admin. CLI hỏi mật khẩu.
7. Mở ba terminal và chạy lần lượt
   - pnpm --filter @sourcinghub/api dev
   - pnpm --filter @sourcinghub/worker start
   - pnpm --filter sourcinghub-web dev
8. Mở http://localhost:5180/login và đăng ký. Xem email local ở http://localhost:8025, mở liên kết, nhấn xác minh rồi đăng nhập.

Mailpit nhận thư để kiểm chứng local. Để gửi vào hộp thư thật, đổi SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD và MAIL_FROM sang tài khoản SMTP của bạn. Nếu gửi lỗi, API báo chưa gửi được và tài khoản có thể dùng Gửi lại.

## Phân quyền và dữ liệu cũ

Đăng ký công khai gán mã role operator của base, hiển thị là Người dùng. Admin dùng mã admin. Viewer giữ chế độ chỉ đọc cho dữ liệu cũ. Payload đăng ký không nhận role.

Tài khoản có trước migration và tài khoản tạo qua admin/CLI được xem là tài khoản do quản trị cấp. Đăng ký công khai luôn bắt đầu với email chưa xác minh.

Dữ liệu mỗi lần chạy gắn với created_by, bao gồm cả admin. Quyền quản trị hạ tầng không tự cấp quyền đọc lần chạy của tài khoản khác.

## Kiểm chứng

- Đăng ký, nhận thư, thử đăng nhập trước xác minh phải bị từ chối, sau xác minh đăng nhập thành công.
- Dùng lại liên kết phải báo đã dùng/hết hạn. Thử gửi lại thư.
- Người dùng gọi API quản trị phải nhận 403.
- Hai tài khoản chỉ đọc và xuất được dữ liệu lần chạy của mình.
- Tìm Đèn LED, bổ sung LED灯 và LED lighting, chọn thành phố và nhà máy OEM/ODM. Xem trước phải có tên sản phẩm, không chứa thương hiệu mỹ phẩm mặc định.
- Tạo lần chạy, kiểm tra criteria.sourcing. Crawl thực cần cấu hình nguồn, LLM và phiên trình duyệt tương ứng.

## Phạm vi hiện tại

Điểm số còn dựa trên quy tắc base, cần hiệu chỉnh tiếp theo ngành và tiêu chí mua hàng. Năng lực OEM/ODM cần đối chiếu bằng chứng và hiện được nhóm trong một lựa chọn.

Endpoint mới
- POST /api/v1/auth/register
- POST /api/v1/auth/resend-verification
- POST /api/v1/auth/verify-email

API tạo/xem trước lần chạy nhận thêm sourcing gồm product_type, product_terms và description. Các yêu cầu cũ dùng brand_keys tiếp tục được hỗ trợ.

## Kiểm tra đã thực hiện khi đóng gói

- TypeScript API, worker và web.
- Build Vite production.
- 414 kiểm thử core đạt.
- 19 kiểm thử giao diện tập trung vào form sản phẩm, tùy chọn nguồn và xác minh email đạt.
- Smoke test API qua Fastify inject, PostgreSQL giả lập và SMTP cục bộ đạt: đăng ký, email chưa xác minh, token được băm, xác minh một lần, chặn dùng lại, kiểm tra độ dài mật khẩu, chặn tài khoản chưa xác minh và chặn user gọi admin.
- Lint các tệp nghiệp vụ mới và form mới đạt.
- Một số kiểm thử giao diện cũ vẫn kỳ vọng operator/viewer truy cập trang quản trị hoặc giao diện từ chối cũ. Cần cập nhật các kiểm thử này theo phân quyền mới khi tiếp tục phát triển.
- Chưa kiểm chứng migration trên PostgreSQL thật, gửi SMTP đến hộp thư Internet và crawl bằng tài khoản dịch vụ thật trong môi trường này.
