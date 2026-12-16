## Quyền hiện hành

[Admin](admin-management.png) đăng nhập vào Cấu hình và chỉ có bảy mục quản lý. Xem [ma trận API](audit-rbac.md). Admin không được tạo lần chạy đơn, hàng loạt hoặc qua lịch. User vẫn tạo được lần chạy cá nhân. Kiểm tra lại bằng cách đăng nhập riêng từng vai trò rồi mở /runs/new. Admin quay về /configs, User thấy biểu mẫu.

## Lịch sử triển khai

**Cập nhật phân quyền** Xem [ma trận mới](audit-rbac.md). Chạy pnpm db:migrate trước khi khởi động phiên bản mới. Migration 0017 thay ràng buộc một danh sách đang dùng toàn hệ thống bằng một danh sách cho mỗi tài khoản. Danh sách đã gắn với lần chạy cũ vẫn được giữ. User có thể chọn dùng danh sách ngay khi nhập. Không cấp quyền đổi danh sách sau khi nhập. Phiên VNC của User yêu cầu việc đã nhận thuộc lần chạy cá nhân. Hồ sơ trình duyệt vẫn là tài nguyên dùng chung của hệ thống.

# Bàn giao UI và quyền truy cập

Nhánh codex/ui-redesign-rbac. [Kiến trúc, kế hoạch, quyền và API](audit-rbac.md). Dùng Ponytail, Unslop, Playwright MCP, Vitest, PostgreSQL và MinIO local. Không thay stack, không thêm migration, không reset cơ sở dữ liệu.

## Thay đổi

- apps/api/src/handlers/accounts.ts bổ sung email_verified và run_counts theo trạng thái cho GET /api/v1/users. Chỉ Admin được gọi. Thống kê gồm cả nhiệm vụ lưu trữ, loại trừ nhiệm vụ không có chủ. Log tạo và sửa tài khoản dùng ID và trạng thái, không ghi mật khẩu. Sửa kiểm tra Admin cuối khi đích vốn đã bị khóa. Cập nhật packages/contracts/src/auth.ts, web/src/api/openapi.json và schema.d.ts.
- events.ts kiểm tra phiên SSE mỗi 20 giây. vnc.ts và packages/db/src/repos/human-tasks.ts kiểm tra quyền quản trị lúc mở và mỗi 60 giây. Lỗi kiểm tra sẽ đóng kết nối. evidence.ts chặn link ký nếu chủ nhiệm vụ bị khóa hoặc không còn tồn tại. Các file cũ không có chủ cũng chịu giới hạn này.
- web/src/auth/LoginPage.tsx cải thiện bố cục di động. DashboardPage.tsx phân biệt thống kê cá nhân và quản trị. Lượt nhà cung cấp là tổng số theo từng nhiệm vụ, có thể trùng giữa các nhiệm vụ. UsersPage.tsx tìm theo email, phân trang 15 dòng phía trình duyệt và hiển thị xác minh cùng tổng nhiệm vụ. Danh sách đầy đủ vẫn được tải về Admin.
- Kiểm thử mới trong apps/api/test/access.test.ts và hai tệp sourcing.test.ts của worker và browser-host. Cập nhật browser.test.ts, migrate.test.ts, openapi.test.ts và ProxiesPage.test.tsx để kiểm tra hạ quyền, migration 0016, thương hiệu tùy chọn và thao tác dán danh sách proxy.

## Chạy và kiểm chứng

1. Dùng bản sao local với Node và pnpm theo package.json. Kiểm tra .env trỏ tới dịch vụ thử nghiệm, không bật mock. Chạy pnpm install --frozen-lockfile, pnpm infra:up, pnpm db:migrate và pnpm dev. Mở http://localhost:5180.
2. Dùng địa chỉ mới trong DB thử nghiệm. Chạy pnpm admin:create --email admin-test@example.org và nhập mật khẩu ngẫu nhiên riêng khi được hỏi. CLI có thể cập nhật tài khoản đã tồn tại. Đăng ký User từ /login và mở thư xác minh ở Mailpit local cổng 8125.
3. Đăng nhập trong hai ngữ cảnh riêng. User xem /, /runs/new, chọn nhà máy OEM/ODM và nhập số lượng trong mô tả. Không gửi yêu cầu có phí nếu chưa cấu hình môi trường thử. Mở /settings/users phải bị từ chối. Admin tìm User, kiểm tra trạng thái xác minh, khóa rồi kiểm tra /me của User trả 401, sau đó mở lại.
4. Chạy pnpm lint, pnpm typecheck, pnpm build và pnpm --filter @sourcinghub/api openapi:check. Chạy pnpm -r test --maxWorkers=3 --testTimeout=20000. Cấu hình TEST_DATABASE_URL và TEST_S3_ENDPOINT, TEST_S3_ACCESS_KEY, TEST_S3_SECRET_KEY cho dịch vụ tạm. Compose hiện dùng cổng MinIO 60000, còn bộ test mặc định 59000.
5. Kiểm tra git log --oneline origin/codex/verify-github-push..HEAD và git diff --stat origin/codex/verify-github-push...HEAD để xem commit và tệp thay đổi.

## Bằng chứng trình duyệt

[Đăng nhập trước](login-before.png) · [Sau](login-after.png) · [User](operator-dashboard.png) · [Admin trước khi tách quyền](admin-dashboard.png)

Playwright MCP dùng bản build với API local, DB tạm và tài khoản example.org. Đã kiểm tra đăng nhập hai vai trò, sidebar, dashboard trống, mở form tìm nguồn, từ chối URL quản trị, tìm theo email, khóa và mở lại. Đã kiểm tra form đăng ký và bảng tài khoản ở chiều rộng 375 px. Phiên mới chưa có cookie trả 401 cho refresh. Không dùng tài khoản sản xuất.

## Chưa hoàn thiện

Còn ba giá trị role để bảo toàn viewer. Chưa có hồ sơ tự sửa, quên mật khẩu qua email, danh sách nhiệm vụ toàn hệ thống có lọc hoặc chạy lại thay người khác, trang audit bền vững, hạn mức cá nhân, giám sát worker tổng hợp, so sánh, yêu thích, dự toán, báo cáo và đề xuất AI riêng. Cần xác định chính sách truy cập dữ liệu xuyên tài khoản và mô hình lưu các chức năng mới. Chưa chạy crawler ngoài mạng, kiểm tra tải, luồng email thật hay E2E thu hồi từng liên kết và WebSocket. Không coi danh mục route là chứng nhận an toàn toàn hệ thống.

## Kết quả kiểm tra

Lint, typecheck, OpenAPI và build đạt. Vite cảnh báo chunk trên 500 kB. Tổng hợp các lượt cuối theo gói có 865 bài đạt gồm 230 web, 414 core, 52 DB, 110 infra, 29 export, 15 sources, 10 contracts, 3 API, 1 browser-host và 1 worker. Lần chạy web mặc định gặp timeout trên máy này. Lần kiểm tra cuối dùng 3 worker Vitest và timeout 20 giây, giữ toàn bộ assertion. jsdom cảnh báo chưa hỗ trợ scrollTo. Ba test MinIO ban đầu bị bỏ qua đã chạy đạt khi dùng đúng cấu hình local.

Commit backend 5515dbf. Commit giao diện và tài liệu là commit chứa bản bàn giao này.
