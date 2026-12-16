# Nguồn gốc và phạm vi kế thừa

SourcingHub SaaS là một dự án riêng do Nguyễn Văn Công yêu cầu phát triển từ mã nguồn CrawlLabs đã cung cấp trong cuộc trò chuyện.

Base gốc là crawllabs.zip. Bản SaaS trung gian là crawllabs-saas-tai-khoan-va-tim-nguon.zip với SHA-256 4e5e1c4f78d24711cb4f735413b6db236b64f5506f6ca14552324897c8304e69.

Dự án kế thừa thuật toán thu thập, xử lý dữ liệu, điều phối worker và bằng chứng. Các chức năng tài khoản, xác minh email và form tìm nguồn theo sản phẩm được phát triển từ nhu cầu của người dùng.

Dự án sử dụng namespace @sourcinghub, tên web sourcinghub-web, database và hạ tầng local riêng. Các tệp trong docs/legacy và các ADR kế thừa mô tả lịch sử thiết kế của base. README ở gốc là hướng dẫn chạy dự án hiện tại.

Mã nguồn bên thứ ba và các ghi nhận tác giả được giữ trong third-party và các phần ghi chú tương ứng.
