# SourcingHub SaaS

Dự án độc lập được phát triển từ base CrawlLabs do người dùng cung cấp, phục vụ tìm nguồn hàng và xưởng gia công theo nhu cầu.

## Chức năng hiện tại

- Đăng ký, đăng nhập, xác minh email, gửi lại thư xác minh.
- Admin quản lý tài khoản, cấu hình nguồn, LLM và trình duyệt.
- Người dùng tạo và theo dõi lần tìm kiếm, đọc kết quả và bằng chứng trong phạm vi tài khoản.
- Nhập loại sản phẩm, cách gọi tương đương, mô tả chi tiết, thành phố, mô hình nhà cung cấp và nguồn.
- Bộ từ khóa riêng theo từng nhu cầu, xử lý nền và lưu bằng chứng kế thừa crawler.
- Hỗ trợ lựa chọn nhà máy OEM/ODM. Thông tin năng lực trong kết quả vẫn được đối chiếu với nguồn.

## Công nghệ

React/Vite, TypeScript, Fastify, PostgreSQL, Graphile Worker, Playwright, MinIO và SMTP. Đây là các công nghệ hiện có của base được tiếp tục sử dụng trong dự án riêng.

Các package nội bộ dùng namespace @sourcinghub. Thư mục gốc là sourcinghub-saas.

## Cài đặt

Yêu cầu Node.js 22 trở lên, pnpm theo package.json, Docker Desktop đang chạy.

Mở terminal tại thư mục gốc rồi chạy

    pnpm install --frozen-lockfile
    pnpm run setup
    pnpm infra:up
    pnpm db:migrate
    pnpm admin:create --email admin@example.com

Lệnh tạo admin hỏi mật khẩu tối thiểu 12 ký tự. Sau đó chạy

    pnpm dev

Web mở tại http://localhost:5180, API tại http://localhost:8100.

Lệnh setup tạo .env và khóa ngẫu nhiên riêng. Khi chạy lại, setup giữ cấu hình đã tạo. Cơ sở dữ liệu và bucket bằng chứng mới bắt đầu với dữ liệu trống. Đăng nhập admin rồi cấu hình nguồn tìm kiếm và LLM trước khi crawl thật.

Nếu phiên bản pnpm không chuyển tiếp đối số email qua script, dùng lệnh trực tiếp

    pnpm --filter @sourcinghub/worker admin user create --role admin --email admin@example.com

## Cấu hình độc lập

| Thành phần | Thiết lập mặc định |
| --- | --- |
| Tên Docker Compose | sourcinghub-saas |
| PostgreSQL | localhost:56432, database sourcinghub |
| MinIO API và console | localhost:60000 và localhost:60001 |
| Bucket | sourcinghub-evidence |
| SMTP local | localhost:1125 |
| Hộp thư thử nghiệm | http://localhost:8125 |
| Web | localhost:5180 |
| API | localhost:8100 |
| Browser Host tùy chọn | localhost:8888 |

Các volume PostgreSQL, MinIO và browser profile nằm trong project Compose mới. Phần schema SQL bên trong database vẫn dùng tên sourcing cho tương thích mô hình kế thừa.

Các mật khẩu hạ tầng trong Compose phục vụ môi trường local. .env giữ khóa ứng dụng mới và không được đóng gói trong mã nguồn.

## Xác minh email

1. Mở /login và chọn Đăng ký.
2. Nhập email, mật khẩu.
3. Mở http://localhost:8125 để đọc thư local.
4. Mở liên kết, nhấn Xác minh email rồi đăng nhập.

Để thư đến Gmail hoặc hộp thư thật, cấu hình SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD và MAIL_FROM trong .env. Liên kết lấy tên miền từ PUBLIC_BASE_URL. Token có hiệu lực 24 giờ, lưu dưới dạng băm và dùng một lần.

## Tìm nguồn

Ví dụ nhập loại sản phẩm Đèn LED, bổ sung LED灯 và LED lighting vào tên tìm kiếm, chọn thành phố và mô hình nhà máy OEM/ODM. Mô tả có thể chứa vật liệu, quy cách, số lượng và yêu cầu đóng gói.

Các tên tương đương được dùng khi sinh truy vấn và nhận diện kết quả. Mô tả được lưu cùng nhu cầu và đưa vào ngữ cảnh trích xuất nếu LLM đã cấu hình. Hệ thống chưa tự dịch mọi loại sản phẩm. Tên tiếng Trung hoặc tiếng Anh do người dùng bổ sung sẽ giúp tăng phạm vi tìm.

## Phân quyền

Mã vai trò admin là quản trị viên. Người dùng đăng ký công khai được gán mã operator của mô hình dữ liệu kế thừa và hiển thị là Người dùng. Viewer được giữ cho tài khoản chỉ đọc do quản trị cấp.

Người dùng xem dữ liệu có created_by là chính mình. Quyền admin quản lý hệ thống được kiểm tra tại backend. API và giao diện đều có cơ chế giới hạn thao tác theo quyền.

## Các lệnh phát triển

    pnpm dev
    pnpm build
    pnpm typecheck
    pnpm test:sourcing
    pnpm test:saas-ui
    pnpm openapi
    pnpm infra:down

Có thể chạy từng tiến trình trong terminal riêng

    pnpm --filter @sourcinghub/api dev
    pnpm --filter @sourcinghub/worker start
    pnpm --filter sourcinghub-web dev

Chỉ chạy các lệnh tại thư mục dự án mới. Xem docs/NGUON-GOC.md để biết quan hệ kế thừa mã nguồn và docs/KIEM-CHUNG.md để biết phạm vi kiểm tra.
